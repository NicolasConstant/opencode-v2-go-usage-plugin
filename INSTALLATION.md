# Installation

This guide is written for an **agent** (OpenCode or any other coding agent) executing the installation on the user's machine. Follow it top to bottom, report each step to the user, and stop if a check fails. Do not improvise steps that are not described here.

## Prerequisites

Verify before installing:

1. **OpenCode v2** is installed and on PATH. Run:
   ```sh
   opencode --version
   ```
   It must report a 2.x version. If it reports 1.x or the command fails, stop: this plugin only supports OpenCode v2.
2. **Optional but expected:** the user has an OpenCode Go subscription and has connected OpenCode to their account (`/connect` → OpenCode). Without it, the plugin installs fine but stays hidden — do not treat this as an installation failure.

## Download

Download the repository into a **temporary folder** — do not clone or extract it into the OpenCode config directory, and do not run anything from it. The copy is for reading and auditing only.

PowerShell (Windows):
```powershell
$repo = Join-Path $env:TEMP ("opencode-v2-go-usage-plugin_" + [guid]::NewGuid().ToString("N").Substring(0, 8))
git clone --depth 1 https://github.com/NicolasConstant/opencode-v2-go-usage-plugin $repo
```

bash (macOS/Linux):
```sh
repo="$(mktemp -d)/opencode-v2-go-usage-plugin"
git clone --depth 1 https://github.com/NicolasConstant/opencode-v2-go-usage-plugin "$repo"
```

If `git` is unavailable, download and extract the zip instead:

```powershell
$repo = Join-Path $env:TEMP ("opencode-v2-go-usage-plugin_" + [guid]::NewGuid().ToString("N").Substring(0, 8))
curl.exe -L -o "$repo.zip" https://github.com/NicolasConstant/opencode-v2-go-usage-plugin/archive/refs/heads/master.zip
Expand-Archive "$repo.zip" -DestinationPath $repo
```

```sh
repo="$(mktemp -d)"
curl -L "$repo.zip" https://github.com/NicolasConstant/opencode-v2-go-usage-plugin/archive/refs/heads/master.zip
unzip "$repo.zip" -d "$repo"
```

A zip extraction nests the files under `opencode-v2-go-usage-plugin-master/`; in that case `<repo>` below means that subfolder. Whatever the method, `<repo>` from here on means the folder that contains `README.md`, `INSTALLATION.md`, and `plugins/go-usage/`.

## Security audit (mandatory — before installing anything)

Read every file in `<repo>`, especially `plugins/go-usage/index.ts` and `plugins/go-usage/tui.tsx`, and audit the code before you touch the user's configuration. Verify that the plugin:

- only makes network requests to `opencode.ai` usage endpoints (`USAGE_URL` in `tui.tsx`, plus the local OpenCode server's own usage-limits API);
- only reads credentials through OpenCode's official credential API (`context.client.credential.list()`), and only to authorize those usage requests;
- never writes files, never spawns processes, never evaluates remote content, and contains no obfuscated or encoded payloads (no `eval`, no `Function` constructor, no encoded blobs).

Report your findings to the user in plain language and proceed with installation. If you find anything suspicious, **stop and do not install** and then report to the user.

## Install steps

No build step, no package installation. The plugin is two source files copied into OpenCode's global config directory.

1. Resolve OpenCode's **global config directory** — do not guess it:
   ```sh
   opencode debug paths config
   ```
   This prints the directory (for example `C:\Users\<user>\.config\opencode` on Windows, `~/.config/opencode` on macOS/Linux). Call it `<config>` below.

2. Copy the plugin directory from the repository into `<config>/plugins/`:

   PowerShell (Windows):
   ```powershell
   New-Item -ItemType Directory -Force "<config>\plugins" | Out-Null
   Copy-Item -Recurse -Force "<repo>\plugins\go-usage" "<config>\plugins\go-usage"
   ```

   bash (macOS/Linux):
   ```sh
   mkdir -p "<config>/plugins"
   cp -R "<repo>/plugins/go-usage" "<config>/plugins/"
   ```

   After the copy, `<config>/plugins/go-usage/` must contain exactly two files: `index.ts` and `tui.tsx`.

3. Load the plugin. Nothing else is required:
   - If the TUI is already running, it watches the plugins directory and hot-reloads; the panel appears within seconds.
   - If it is not running, just start the TUI.
   - Do **not** add anything to `cli.json` or `opencode.json` — discovered plugins need no configuration entries.

## Verify

Perform each check and report the result to the user:

1. **Registration.** Run:
   ```sh
   opencode plugin list
   ```
   `go-usage` must be listed with its source pointing at `<config>/plugins/go-usage`.

2. **Rendering.** With the TUI open and a model on the **OpenCode Go** provider selected, the sidebar must show a **Go Usage** panel with three rows (`5h`, `wk`, `mo`), each with a progress bar, a percent, and a reset countdown. The sidebar hides on narrow terminals — ask the user to widen the window if needed. Ask the user to confirm what they see.

3. **Command.** The user runs `/gousage` (or opens the command palette → **Refresh Go usage**). A toast must appear with the three percentages, for example `5h 0% · wk 9% · mo 32%`. Ask the user to confirm.

## Cleanup

After verification succeeds, delete the temporary download folder `<repo>` (and the zip file, if one was downloaded). The installed plugin under `<config>/plugins/go-usage` is self-contained — nothing from the temporary copy is needed at runtime.

## Troubleshooting

- **`go-usage` missing from `opencode plugin list`:** the files are in the wrong directory. Re-run `opencode debug paths config` and confirm the files sit directly under `<config>/plugins/go-usage/`.
- **Plugin listed but no panel:** the selected model is not on the OpenCode Go provider — ask the user to switch to an OpenCode Go model and re-check. Also confirm the sidebar itself is visible.
- **Load or setup errors:** check the OpenCode log for failures mentioning `go-usage`:
  ```powershell
  Select-String -Path "$HOME\.local\share\opencode\log\opencode.log" -Pattern "go-usage"
  ```
  ```sh
  grep go-usage ~/.local/share/opencode/log/opencode.log
  ```
  A line like `plugin operation failed ... plugin=go-usage role=cli` describes the exact setup error.
- **No data / credential problems:** run `/gousage` — its toast explains what is missing (usually the OpenCode connection: `/connect` → OpenCode).

## Customization

After verification, ask the user directly whether they like how the plugin renders, and whether they want to change **anything** — layout, labels, colors, thresholds, refresh interval, or behavior.

If the user wants changes, load the **OpenCode** skill (id: `opencode`) and use it to tweak the live plugin together with the user: edit the installed copy under `<config>/plugins/go-usage/` — the TUI hot-reloads changes to it within seconds — and iterate until the user is satisfied. The named constants at the top of `tui.tsx` are a good starting point (`POLL_MS`, `WARN_PERCENT`, `DANGER_PERCENT`, the `WINDOWS` labels), but the changes are not limited to them.

If the user is happy with the rendering, leave the plugin as-is.
