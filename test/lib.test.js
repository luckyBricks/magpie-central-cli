import { expect, test } from "bun:test"
import { mkdtemp, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { airBinaries, fetchQuota, toUsage, usageFor, resetQuotaCache, listProviderModels, applyExclude, baseURL, buildProvider, resolveAllModels, PROVIDER_ID, LEGACY_PROVIDER_IDS, airDir, userHome, airStatus, NEED_AIR, fetchModels, modelMap, readProxy, AirNotReadyError } from "../lib.js"
import { ICON } from "../icons.js"

const proxy = { port: 19516, secret: "abc123" }

test("base URLs match the proxy URL scheme", () => {
  expect(baseURL(proxy, "anthropic")).toBe("http://127.0.0.1:19516/wire/abc123/claude-code/anthropic/v1")
  expect(baseURL(proxy, "openai")).toBe("http://127.0.0.1:19516/wire/abc123/codex/openai/v1")
  expect(baseURL(proxy, "vertex")).toBe("http://127.0.0.1:19516/wire/abc123/antigravity/vertex/v1beta1/projects/wire-project/locations/wire-location/publishers/google")
})

const down = async () => { throw new Error("down") }
const json = (body, ok = true) => async () => ({ ok, json: async () => body })

test("one Air provider; falls back to static models per route when /models fails", async () => {
  const p = await buildProvider(proxy, {}, down)
  expect(p.name).toBe("Air")
  expect(p.options.apiKey).toBe("wire-proxy")
  expect(p.models["claude-sonnet-5-5"].provider).toEqual({ npm: "@ai-sdk/anthropic", api: baseURL(proxy, "anthropic") })
  expect(p.models["gpt-5.3-codex"].provider.npm).toBe("@ai-sdk/openai")
  expect(p.models["gemini-3.5-flash"].provider).toEqual({ npm: "@ai-sdk/google", api: baseURL(proxy, "vertex") })
})

test("live models from all routes are merged, one SDK/URL per model, nothing filtered by default", async () => {
  const f = async (url) => {
    const u = String(url)
    if (u.includes("/anthropic/")) return { ok: true, json: async () => ({ data: [{ id: "claude-x-eap", display_name: "X EAP" }] }) }
    if (u.includes("/openai/")) return { ok: true, json: async () => ({ data: [{ id: "text-embedding-3" }] }) }
    return { ok: true, json: async () => ({ publisherModels: [{ versionId: "gem-1" }] }) }
  }
  const m = await resolveAllModels(proxy, {}, f)
  expect(Object.keys(m)).toEqual(["claude-x-eap", "text-embedding-3", "gem-1"])
  expect(m["claude-x-eap"]).toMatchObject({ name: "X EAP", route: "anthropic" })
  expect(m["gem-1"].route).toBe("vertex")
})

test("an id served by two routes is kept under both, the later one namespaced", async () => {
  const f = async () => ({ ok: true, json: async () => ({ data: [{ id: "same" }], publisherModels: [{ versionId: "same" }] }) })
  const m = await resolveAllModels(proxy, {}, f)
  expect(Object.keys(m)).toEqual(["same", "openai/same", "vertex/same"])
  expect(m["vertex/same"]).toMatchObject({ id: "same", route: "vertex" })
  const p = await buildProvider(proxy, {}, f)
  expect(p.models["vertex/same"].id).toBe("same")
  expect("id" in p.models.same).toBe(false)
})

test("exclude option drops matching ids", async () => {
  const f = json({ data: [{ id: "a-eap" }, { id: "b" }] })
  const m = await resolveAllModels(proxy, { routes: ["anthropic"], exclude: ["-eap$"] }, f)
  expect(Object.keys(m)).toEqual(["b"])
  expect(applyExclude([{ id: "q" }])).toEqual([{ id: "q" }])
})

test("fetchModels paginates; unknown route has no listing", async () => {
  const pages = [{ data: [{ id: "a" }], has_more: true, last_id: "a" }, { data: [{ id: "b" }], has_more: false }]
  const urls = []
  const f = async (u) => { urls.push(u); return { ok: true, json: async () => pages.shift() } }
  expect((await fetchModels(proxy, "anthropic", f)).map((m) => m.id)).toEqual(["a", "b"])
  expect(urls[1]).toContain("after_id=a")
  expect(await fetchModels(proxy, "nope", f)).toBeNull()
  expect(await fetchModels(proxy, "openai", json({}, false))).toBeNull()
})

test("vertex lists via the publisher endpoint and follows nextPageToken", async () => {
  const pages = [
    { publisherModels: [{ name: "publishers/google/models/g-a", versionId: "g-a" }], nextPageToken: "t1" },
    { publisherModels: [{ name: "publishers/google/models/g-b" }] },
  ]
  const urls = []
  const f = async (u, init) => { urls.push([u, init.headers]); return { ok: true, json: async () => pages.shift() } }
  expect((await fetchModels(proxy, "vertex", f)).map((m) => m.id)).toEqual(["g-a", "g-b"])
  expect(urls[0][0]).toContain("/wire/abc123/antigravity/vertex/v1beta1/publishers/google/models?")
  expect(urls[0][0]).not.toContain("projects/")
  expect(urls[1][0]).toContain("pageToken=t1")
  expect(urls[0][1]["x-goog-api-key"]).toBe("wire-proxy")
})

test("overrides win; dynamic:false skips the network; routes filters", async () => {
  let calls = 0
  const f = async () => { calls++; throw new Error("no") }
  const m = await resolveAllModels(proxy, { routes: ["openai", "anthropic"], models: { openai: ["x"] }, dynamic: false }, f)
  expect(Object.values(m).map((e) => e.route)).toContain("anthropic")
  expect(Object.values(m).some((e) => e.route === "vertex")).toBe(false)
  expect(m.x).toMatchObject({ route: "openai" })
  expect(calls).toBe(0)
  expect(modelMap("openai", { y: { name: "Y" } })).toEqual({ y: { name: "Y" } })
})

test("airDir falls back to legacy ~/.wire only when the new dir is empty", async () => {
  const home = await mkdtemp(join(tmpdir(), "home-"))
  const fs = await import("node:fs/promises")
  expect(airDir({}, home)).toBe(join(home, ".jetbrains-central"))
  await fs.mkdir(join(home, ".wire"))
  expect(airDir({}, home)).toBe(join(home, ".wire"))
  await fs.mkdir(join(home, ".jetbrains-central"))
  expect(airDir({}, home)).toBe(join(home, ".wire"))
  await writeFile(join(home, ".jetbrains-central", "config.json"), "{}")
  expect(airDir({}, home)).toBe(join(home, ".jetbrains-central"))
  expect(airDir({ AIR_HOME: "/x" }, home)).toBe("/x")
})

test("readProxy reads config.json and fails clearly when not ready", async () => {
  const dir = await mkdtemp(join(tmpdir(), "air-"))
  await expect(readProxy(dir)).rejects.toBeInstanceOf(AirNotReadyError)
  await writeFile(join(dir, "config.json"), JSON.stringify({ proxy_port: 1234 }))
  await expect(readProxy(dir)).rejects.toThrow(/proxy_secret/)
  await writeFile(join(dir, "config.json"), JSON.stringify({ proxy_port: 1234, proxy_secret: "s" }))
  expect(await readProxy(dir)).toMatchObject({ port: 1234, secret: "s" })
})

test("the provider icon is a data:image Magpie accepts", () => {
  expect(ICON).toMatch(/^data:image\//)
  expect(ICON.length).toBeLessThan(3 << 19)
})

test("airStatus: not ready without config or without a live proxy", async () => {
  const dir = await mkdtemp(join(tmpdir(), "air-"))
  expect(await airStatus(dir, down)).toMatchObject({ ready: false })
  await writeFile(join(dir, "config.json"), JSON.stringify({ proxy_port: 1234, proxy_secret: "s" }))
  const dead = await airStatus(dir, down)
  expect(dead.ready).toBe(false)
  expect(dead.reason).not.toContain('"s"')
  const up = await airStatus(dir, async () => ({ ok: true }))
  expect(up).toMatchObject({ ready: true, proxy: { port: 1234 } })
  expect(NEED_AIR).toBe("需要运行登录 Air CLI")
})

test("package.json carries the plugin's own icon as a data:image URI", async () => {
  const pkg = JSON.parse(await Bun.file(new URL("../package.json", import.meta.url)).text())
  expect(pkg.magpie.icon).toMatch(/^data:image\/png;base64,/)
  expect(pkg.magpie.icon.length).toBeLessThan(3 << 19)
})

test("provider.models hook lists live models of every route in Magpie's full shape", async () => {
  const dir = await mkdtemp(join(tmpdir(), "air-"))
  await writeFile(join(dir, "config.json"), JSON.stringify({ proxy_port: 19516, proxy_secret: "abc123" }))
  const f = async (url) => {
    const u = String(url)
    if (!u.includes("/models")) return { ok: true }
    if (u.includes("/anthropic/")) return { ok: true, json: async () => ({ data: [{ id: "m1", display_name: "M One" }] }) }
    if (u.includes("/openai/")) return { ok: true, json: async () => ({ data: [{ id: "g1" }] }) }
    return { ok: true, json: async () => ({ publisherModels: [{ versionId: "v1" }] }) }
  }
  const kept = { id: "m1", name: "user" }
  const out = await listProviderModels({ models: { m1: kept } }, {}, dir, f)
  expect(out.m1).toBe(kept)
  const fresh = await listProviderModels({ models: {} }, {}, dir, f)
  expect(Object.keys(fresh)).toEqual(["m1", "g1", "v1"])
  expect(fresh.m1.name).toBe("M One")
  expect(fresh.m1.providerID).toBe("air")
  expect(fresh.m1.api).toMatchObject({ id: "m1", npm: "@ai-sdk/anthropic", url: "http://127.0.0.1:19516/wire/abc123/claude-code/anthropic/v1" })
  expect(fresh.g1.api).toMatchObject({ npm: "@ai-sdk/openai", url: "http://127.0.0.1:19516/wire/abc123/codex/openai/v1" })
  expect(fresh.v1.api.npm).toBe("@ai-sdk/google")
  expect(fresh.m1.capabilities.toolcall).toBe(true)
})

test("provider.models hook throws when Air CLI is not ready", async () => {
  const dir = await mkdtemp(join(tmpdir(), "air-"))
  await expect(listProviderModels("openai", { models: {} }, {}, dir, down)).rejects.toThrow()
})

test("WIRE_PROXY_PORT overrides proxy_port like air does; bad values are ignored", async () => {
  const dir = await mkdtemp(join(tmpdir(), "air-"))
  await writeFile(join(dir, "config.json"), JSON.stringify({ proxy_port: 20000, proxy_secret: "s" }))
  expect((await readProxy(dir, {})).port).toBe(20000)
  expect((await readProxy(dir, { WIRE_PROXY_PORT: "23456" })).port).toBe(23456)
  expect((await readProxy(dir, { WIRE_PROXY_PORT: "abc" })).port).toBe(20000)
})

test("config.json with a UTF-8 BOM (Windows editors) still parses", async () => {
  const dir = await mkdtemp(join(tmpdir(), "air-"))
  await writeFile(join(dir, "config.json"), "\uFEFF" + JSON.stringify({ proxy_secret: "s" }))
  expect(await readProxy(dir, {})).toMatchObject({ port: 19516, secret: "s" })
})

test("home follows the platform: USERPROFILE on Windows, HOME elsewhere", () => {
  expect(userHome({ USERPROFILE: "C:\\Users\\a", HOME: "/h" }, "win32")).toBe("C:\\Users\\a")
  expect(userHome({ USERPROFILE: "C:\\Users\\a", HOME: "/h" }, "darwin")).toBe("/h")
})

test("an unreadable data dir does not crash airDir", () => {
  expect(airDir({}, "/nonexistent-home-dir")).toBe(join("/nonexistent-home-dir", ".jetbrains-central"))
})

const QUOTA = {
  email: "a@b.c", license_name: "JetBrains Team", managed: false, used_dollars: "17.42", max_dollars: "1000.00",
  tariff_quota: { current: "17.42", maximum: "1000.00", available: "982.58" },
  top_up_quota: { current: "0.00", maximum: "0.00", available: "0.00" },
  refill_last: 1790812800000, refill_next: 1793491199999,
}

test("toUsage maps `air limit --json` to a Magpie usage window", () => {
  const u = toUsage(QUOTA)
  expect(u).toMatchObject({ plan: "JetBrains Team", user: "a@b.c", until: 1793491199999 })
  expect(u.windows).toHaveLength(1)
  expect(u.windows[0]).toMatchObject({ name: "Quota", unit: "credits", amount: 17.42, limit: 1000, resetsAt: 1793491199999, span: 2678400 })
  expect(u.windows[0].used).toBeCloseTo(1.742, 5)
})

test("toUsage: top-up is an aside window; managed sessions have no numbers; unknowns are omitted", () => {
  const withTop = toUsage({ ...QUOTA, top_up_quota: { current: "5", maximum: "20" } })
  expect(withTop.windows[1]).toMatchObject({ name: "Top-up", aside: true, amount: 5, limit: 20, used: 25 })
  const managed = toUsage({ managed: true })
  expect(managed.windows).toEqual([{ name: "Limit", display: "Managed by your Central Server administrator", aside: true }])
  const bare = toUsage({ used_dollars: "1", max_dollars: "0" })
  expect("used" in bare.windows[0]).toBe(false)
  expect("resetsAt" in bare.windows[0]).toBe(false)
})

test("airBinaries: AIR_BIN, then the installer dir, then PATH; .exe on Windows", async () => {
  expect(airBinaries({ AIR_BIN: "/x/air" }, "darwin", "/nonexistent")).toEqual(["/x/air", "air"])
  expect(airBinaries({}, "win32", "C:\\nonexistent")).toEqual(["air.exe"])
  const fs = await import("node:fs/promises")
  const home = await mkdtemp(join(tmpdir(), "home-"))
  await fs.mkdir(join(home, ".local", "bin"), { recursive: true })
  await writeFile(join(home, ".local", "bin", "air"), "")
  expect(airBinaries({}, "darwin", home)).toEqual([join(home, ".local", "bin", "air"), "air"])
})

test("fetchQuota runs `air limit --json`, tries the next binary on ENOENT, and explains failures", async () => {
  const tried = []
  const exec = async (bin, args) => {
    tried.push([bin, args])
    if (bin === "first") throw Object.assign(new Error("nope"), { code: "ENOENT" })
    return JSON.stringify(QUOTA)
  }
  expect((await fetchQuota({ AIR_BIN: "first" }, exec)).email).toBe("a@b.c")
  expect(tried).toHaveLength(2)
  expect(tried[1][1]).toEqual(["limit", "--json"])

  const missing = async () => { throw Object.assign(new Error("x"), { code: "ENOENT" }) }
  await expect(fetchQuota({}, missing)).rejects.toThrow(/Air CLI not found.*AIR_BIN/)
  const fail = (stderr) => async () => { throw Object.assign(new Error("exit 1"), { stderr }) }
  const structured = JSON.stringify({ error: { message: "fetch allowance: not logged in", code: "login_required" } }, null, 2)
  await expect(fetchQuota({}, fail(structured))).rejects.toThrow("air limit failed: fetch allowance: not logged in")
  await expect(fetchQuota({}, fail("warning\nboom\n"))).rejects.toThrow("air limit failed: boom")
  await expect(fetchQuota({}, async () => "not json")).rejects.toThrow(/not JSON/)
})

test("usageFor never throws, caches the call, and retries after an error", async () => {
  resetQuotaCache()
  let calls = 0
  const exec = async () => { calls++; return JSON.stringify(QUOTA) }
  const [a, b, c] = await Promise.all([usageFor({}, exec), usageFor({}, exec), usageFor({}, exec)])
  expect(calls).toBe(1)
  expect(a.windows[0].name).toBe("Quota")
  expect(b).toBe(a)
  expect(c).toBe(a)

  resetQuotaCache()
  const bad = await usageFor({}, async () => { throw Object.assign(new Error("x"), { code: "ENOENT" }) })
  expect(bad.windows).toEqual([])
  expect(bad.error).toMatch(/not found/)
  expect((await usageFor({}, exec)).windows).toHaveLength(1) // error was not cached
  resetQuotaCache()
})

test("the plugin is one provider, Air, with usage; sign-ins of older provider ids are removed", async () => {
  const { createServer } = await import("node:http")
  const srv = createServer((_, res) => res.end("ok"))
  await new Promise((r) => srv.listen(0, "127.0.0.1", r))
  const dir = await mkdtemp(join(tmpdir(), "air-"))
  await writeFile(join(dir, "config.json"), JSON.stringify({ proxy_secret: "s", proxy_port: srv.address().port }))
  process.env.AIR_HOME = dir
  try {
    const mod = await import("../index.js")
    expect(Object.entries(mod).filter(([, v]) => typeof v === "function").map(([k]) => k)).toEqual(["air"])
    const removed = []
    const set = []
    const hooks = await mod.air({ client: { auth: { remove: async (a) => removed.push(a.path.id), set: async (a) => set.push(a.path.id) } } })
    expect(removed).toEqual(LEGACY_PROVIDER_IDS)
    expect(removed).toContain("central")
    expect(set).toEqual(["air"])
    expect(hooks.auth.provider).toBe("air")
    expect(typeof hooks.auth.usage).toBe("function")
    expect((await hooks.auth.loader()).baseURL).toBeUndefined()
    expect(hooks.provider.id).toBe("air")
    const cfg = {}
    await hooks.config(cfg)
    expect(Object.keys(cfg.provider)).toEqual(["air"])
    expect(cfg.provider.air.name).toBe("Air")
  } finally {
    delete process.env.AIR_HOME
    srv.close()
  }
})
