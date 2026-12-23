# magpie-central-cli

Use the models behind a local JetBrains Air CLI proxy in Magpie
(one provider, **Air**, serving the Anthropic, OpenAI and Vertex (Gemini) models of your Air CLI login).

Air CLI is the new name of Central CLI. Since 0.5 the plugin needs **Air CLI 3.0
or newer** and does not work with `central`.

The plugin is plain ES modules with **no dependencies and no build step**, and
contains no absolute paths, usernames or credentials. It works on macOS, Linux
and Windows from wherever you unpack it.

## Prerequisites (on the machine that runs Magpie)

1. [Air CLI](https://github.com/JetBrains/central-cli) 3.0+ installed, `air login` done, and the proxy running
   (`air gateway start`; `air status` to check). On macOS / Linux:
   `curl -fsSL https://download.jetbrains.com/air-cli/stable/install.sh | bash`.
2. Magpie. Bun is only needed to run the unit tests, not to use the plugin.

The plugin finds Air CLI by itself on every start; nothing to configure:

| What | Where it looks |
|---|---|
| Data dir | `%USERPROFILE%\.jetbrains-central` (Windows) / `~/.jetbrains-central` (macOS, Linux); legacy `.wire` if the former is missing or empty. `AIR_HOME` overrides. (Air CLI kept the old directory name.) |
| Port | `proxy_port` in `config.json` (default 19516); the `WIRE_PROXY_PORT` env var overrides it, as it does for `air`. |
| Secret | `proxy_secret` in `config.json` (created when the proxy first starts). |

If Air CLI is not logged in or the proxy is not running, the provider shows as
signed out with the hint "需要运行登录 Air CLI"; start it and sign in again, no
need to toggle the plugin. The proxy secret never leaves the machine, so the
plugin folder is safe to copy anywhere; **do not** copy `~/.jetbrains-central`.

## Quota

The Air provider reports your allowance to Magpie through its `auth.usage`
hook: credits used / limit, percent, and when the period refills (shown on the
provider's account card, in `magpie quota` and `GET /v1/magpie/quotas`). It
belongs to your Air CLI login, not to an API key, and is the data behind
`air limit`.

The plugin gets it by running `air limit --json`, so the **`air` binary must be
on the machine**. It is looked up in `AIR_BIN`, then `~/.local/bin`
(`%USERPROFILE%\.local\bin\air.exe` on Windows), where the installer puts it,
then `PATH` (last, because other tools are also called `air`). The plugin never
reads Air CLI's tokens. If the binary is missing or the login expired, the card
shows the reason instead of numbers. Limits you cannot query (Central Server)
show "Managed by your Central Server administrator". Results are cached for 30 s.

## Upgrading from 0.4 or older

The provider is now `air` (display name **Air**); earlier versions had `central`,
or `central-anthropic` / `-openai` / `-vertex`. Their sign-ins are removed
automatically on load, but **models you picked under them are not carried over**:
pick them again under Air, and point any agent that used a `central/…` model at
the `air/…` one. `CENTRAL_HOME` and `CENTRAL_BIN` are now `AIR_HOME` and
`AIR_BIN`.

## Install / update from GitHub

The source lives at <https://github.com/luckyBricks/magpie-central-cli>. Magpie
can install the plugin straight from GitHub, with no package build or manual
download:

```sh
magpie plugin add luckyBricks/magpie-central-cli
```

You can also add it in Magpie's settings: **插件 → 添加插件**, and enter
`luckyBricks/magpie-central-cli` (or `github:luckyBricks/magpie-central-cli#<tag>`
to pin a branch or tag; without `#ref` the default branch is used).

To update, run:

```sh
magpie plugin update
```

In the app, a plugin with a new version shows a small dot; open **已安装** and
click the update action. Magpie compares the commit the branch or tag points to
with the installed one, so a plugin pinned to a specific commit never shows
updates. Installing or updating restarts the plugin host.

## Install on another computer

Build the package once (any OS with npm):

```sh
npm run pack     # → dist/magpie-central-cli-<version>.tgz (creates dist/ first)
```

Move the `.tgz` to the target machine and unpack it into any folder. The
archive contains a `package/` directory, which is the plugin.

macOS / Linux:

```sh
mkdir magpie-central-cli && tar -xzf magpie-central-cli-0.5.0.tgz -C magpie-central-cli
magpie plugin add ./magpie-central-cli/package
```

Windows (PowerShell; `tar` ships with Windows 10 1803+):

```powershell
mkdir magpie-central-cli; tar -xzf magpie-central-cli-0.5.0.tgz -C magpie-central-cli
magpie plugin add .\magpie-central-cli\package
```

Use an absolute path if you plan to move the shell elsewhere. On macOS the
binary may be `/Applications/magpie.app/Contents/MacOS/magpie` when `magpie` is
not on `PATH`; on Windows use the full path to `magpie.exe` the same way.
Prefer a folder without spaces if your Magpie build complains about the path.

Then check:

```sh
magpie plugin --json                  # load errors, if any
magpie provider test air              # probes one model per vendor
```

Models of all three vendors are listed live through the proxy into the one Air list (each model keeps its own SDK and URL; an id served by two vendors shows the later one as `<route>/<id>`). The plugin hides
nothing; Magpie only shows the ones you pick: `magpie provider models air`
lists them, `+<model>` exposes one. The list refreshes with Magpie's own model
refresh. Options:

```sh
magpie plugin options magpie-central-cli '{"exclude":["-eap$"],"models":{"vertex":["gemini-3.5-flash"]}}'
```

On PowerShell quote the JSON as `'{\"exclude\":[\"-eap$\"]}'` (or use a here-string).

## Troubleshooting

| Symptom | Cause / fix |
|---|---|
| Quota card says "Air CLI not found" | Install Air CLI, or set `AIR_BIN` to the full path of `air` (`air.exe` on Windows) in the environment that starts Magpie. |
| Quota card says you are not logged in | Run `air login`. |
| Provider shows "需要运行登录 Air CLI" | `air login`, `air gateway start`, then sign in again. `air status` should show the proxy running. |
| `cannot read …config.json` in the Magpie log | Air CLI never ran on this user account, or `AIR_HOME`/`HOME`/`USERPROFILE` differ between the shell that started the proxy and the one that started Magpie. |
| `proxy not reachable on 127.0.0.1:<port>` | Proxy stopped, or it uses another port: set `WIRE_PROXY_PORT` the same for Magpie, or `air config set port <port>`. |
| `403 … blocked by AI governance` | Your organisation's allow-list must permit `claude-code`, `codex` and `antigravity`. |
| Magpie on one machine, Air CLI on another | Not supported: the proxy only listens on 127.0.0.1. |

## Develop

```sh
bun test                      # unit tests, no Magpie or Air CLI needed
```

Isolated Magpie sandbox that does not touch your real config (macOS/Linux):

```sh
export AIR_HOME=$HOME/.jetbrains-central           # capture before HOME changes
export HOME=$(mktemp -d) XDG_CONFIG_HOME=$HOME/.config MAGPIE_ADDR=127.0.0.1:0
magpie plugin add ./
```

## License

[MIT](LICENSE)
