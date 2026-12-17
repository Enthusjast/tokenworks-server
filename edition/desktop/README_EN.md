# School desktop configuration

[简体中文](README.md)

The installer carries product identity, the configuration source and its verification key. First launch downloads signed configuration and opens school login. The real OIDC client ID comes from signed configuration, not source or the installer.

Campus startup reads the UI language without reading or subscribing to a DeepSeek account. The campus plugin owns school login; disabling official account and telemetry plugins does not block startup.

Linux virtual machines, WSL and hosts without a GPU render device (such as containers) start with hardware acceleration off, so the GPU process does not keep failing to launch (`launch-failed/1002`); `TOKENWORKS_GPU=1` keeps it on. The check is `campus-gpu.ts` in the patch. Linux builds isolate sharp/libvips GLib symbols before generating the runtime inventory to fix image-processing crashes under Electron. See [build and verification](../../docs/official-desktop/CICD.md) for the patch and native runtime checks.

On Linux, when the appearance follows the system, Electron's `nativeTheme.themeSource` is set to `dark` or `light` from the settings portal's `org.freedesktop.appearance color-scheme` (read with `gdbus` or `dbus-send`) and read again after each `nativeTheme` `updated` event. Electron 44 (Chromium 152) recomputes light or dark from the GTK theme's window background whenever the GTK theme name, prefer-dark, cursor blink or overlay scrolling setting changes, overriding the portal value: with a light GTK theme on a dark desktop the app turns light mid-session until it restarts. Without a portal value, or with "no preference", Chromium still decides. See `campus-linux-theme.ts` in the patch.

| File | Purpose |
| --- | --- |
| `deepseek.patch` | Local changes to the source pinned by `desktop.lock.json` |
| `distribution-policy.json` | Telemetry, DeepSeek account and search opt-outs applied after user preferences |
| `media-browser.lock.json` | Bundled Chromium source and integrity |
| `cua-rebrand.json` | School names for the Computer Use native helpers, with the official values they replace (display name, bundle id, English and Chinese localizations, version info and the helper bundle filename in the installer), applied by `tools/build/cua-rebrand.mjs` |
| `../publisher/` | School configuration bootstrap address and public key |
| `../../content/` | Configuration templates with placeholder client IDs |

`tools/build/build-campus.mjs` selects the required files. Legacy production desktop and software-update configuration in this directory is not included in development packages. Development packages have no production software-update feed.

The maintainer handles configuration signing and server publication using the [operations manual](../../docs/DEPLOY-RUNBOOK.md). The server protocol is unchanged. See the [build and verification](../../docs/official-desktop/CICD.md) for verification.
