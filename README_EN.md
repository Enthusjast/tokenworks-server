<p align="center">
  <img src="docs/assets/banner.svg" width="100%" alt="USTC TokenWorks · 词元工坊 — the desktop AI assistant of USTC">
</p>

<div align="center">

[![Release 0.3.3](https://img.shields.io/badge/release-0.3.3-034ea1?style=flat-square)](https://git.ustc.edu.cn/wangfeng/tokenworks/-/releases/v0.3.3) [![DSH 0.3.0-rc.3](https://img.shields.io/badge/DSH-0.3.0--rc.3-4169e1?style=flat-square)](https://github.com/deepseek-ai/deepseek-harness) [![Platform](https://img.shields.io/badge/platform-Windows%20x64%20%7C%20macOS%20arm64%20%7C%20Linux%20x64-9f2636?style=flat-square)](#pick-your-computer) [![License: MIT](https://img.shields.io/badge/license-MIT-3DA66B?style=flat-square)](#license-and-credits)

[简体中文](README.md) | **English**

### However far your thinking goes, your tokens go with you

Sign in once with USTC Unified Identity and use the models of the university's LLM platform, **no API key needed**.<br>Writing, coding, literature and data, done on your own computer.

**[Download free](#pick-your-computer)** · [Website](https://id.ustc.edu.cn/tokenworks/) · [Guide](https://id.ustc.edu.cn/tokenworks/guide/) · [Release notes](docs/releases/0.3.3.md) · [Feedback](https://git.ustc.edu.cn/wangfeng/tokenworks/-/issues/new) · QQ group 1137321441

</div>

| 01 · Sign in and go | 02 · School models | 03 · Your files stay local |
| --- | --- | --- |
| USTC Unified Identity. No registration, no API key to request or keep safe. | Provided by the Network Information Center's LLM platform, with models and limits by role. | Files live in a workspace you choose; the agent reads and writes under the session's permission policy. |

> [!NOTE]
> Latest release **0.3.3** for Windows, macOS and Linux. Since 0.2.201 the app is built on the official DeepSeek desktop (its runtime is still a release candidate). Upgrading from 0.2.109 or earlier needs one full install, and old conversations are imported automatically; see the [FAQ](#faq).

## One app to get things done

More than chat. TokenWorks reads and writes files, runs code, works web pages and organizes material, carrying a task from start to finish.

| | Feature | Details |
| --- | --- | --- |
| 💬 | **Chat and agents** | Writing, translation and coding. Read and write workspace files and run scripts, every step under the session's permissions; agent teams and background tasks |
| 🧭 | **Four modes** | Standard, Research, Teaching and Learning, switchable above the input box |
| 📄 | **Office and PDF** | Read, create and preview Word, Excel, PowerPoint and PDF; continue editing exports in native apps |
| 🧠 | **Knowledge Studio** | Reports, slides, mind maps, quizzes and flashcards from workspace material, with citations |
| ↩️ | **Undo a wrong turn** | One checkpoint per message. Before rewinding, preview which files will be restored or deleted; current files are kept before restoring |
| 🔁 | **Automatic retries** | Retries on rate limits, timeouts and dropped connections. A turn that still fails can be sent to the school for diagnosis: you see the content first and confirm before upload |
| 📚 | **Literature in one sentence** | Search DBLP and arXiv, fetch BibTeX, download accessible full texts |
| 🌐 | **Search and browse for you** | Web search; open pages in the built-in browser, click, type and take screenshots |
| ✉️ | **Mail assistant** | Check and read mail, save attachments, draft and send; every message asks for your confirmation before it goes out |
| 📱 | **Continue in WeChat** | Scan to bind a desktop session, then assign work and see results on your phone; see the [guide](docs/WECHAT.md) |
| 💭 | **/btw side questions** | Ask a question while a task runs, without interrupting it |
| 🎙️ | **Voice and video** | Local Whisper transcription; audio, subtitle and video generation |
| 🧩 | **Skills and plugins** | Bundled skills, Mermaid diagrams, `/grill-me` to clarify requirements, and more plugins on the Plugins page |
| 📊 | **Usage at a glance** | The account menu shows remaining usage, limits and reset times |
| ✍️ | **Quote text** | Select part of a reply to ask about it or have the agent revise it |
| 🎨 | **Four color schemes** | USTC Blue, Lake Teal, Sakura and the original, in light and dark |
| 🔄 | **In-app updates on all three platforms** | Windows, macOS and Linux check, download and restart to install inside the app, keeping sessions and settings |
| 📐 | **CAD drawings** | View, count and convert DXF/DWG; call it with `/` |
| 🐮 | **And Nuozi keeps you company** | USTC's ox Nuozi sits in a corner of your desktop while you work; turn it on in Settings → Desktop Pet |

The installer bundles Node.js, Python, a browser, FFmpeg, Whisper and more, so nothing else needs installing. **That does not make every feature work offline**: model generation, literature search and web access need the network. The full list and its limits are in [bundled features](docs/FEATURES.md).

## What's new in 0.3.3

If you are on 0.2.201 or later, update inside the app (when coming from 0.2.20x on a Mac, stop long-running tasks first).

- Built on DeepSeek Harness 0.3.0-rc.3; conversations and settings need no migration, "chat" mode keeps only web search and page reading, and computer use stays off by default
- The Mac helper app for "computer use" is bundled again, so the switch no longer flips back
- A broken config profile can be bypassed with safe mode; startup failure reports name the plugin that failed
- Fixes for updates stuck on `stale-release` and for interrupted todo lists
- Security updates for the bundled browser, Python runtime and base dependencies

[Full release notes](docs/releases/0.3.3.md) · [All versions](docs/releases/)

## Pick your computer

The installers include everything needed, and later updates happen inside the app.

| System | Requirements | Download |
| --- | --- | --- |
| **Windows** | Windows 10 / 11 (x64), signed by the University of Science and Technology of China | [Installer](https://id.ustc.edu.cn/tokenworks/download/TokenWorks-windows-x64-setup.exe) |
| **macOS** | macOS 15 or later, Apple silicon, notarized by Apple | [DMG](https://id.ustc.edu.cn/tokenworks/download/TokenWorks-macos-arm64.dmg) |
| **Linux** | x64 single-file AppImage, tested on Ubuntu 22.04 / 24.04 | [AppImage](https://id.ustc.edu.cn/tokenworks/download/TokenWorks-linux-x64.AppImage) |

These links always point to the latest release; installers for each version are on the [GitLab release page](https://git.ustc.edu.cn/wangfeng/tokenworks/-/releases/v0.3.3).

## Three steps to start

1. **Download and install.** On macOS drag "USTC TokenWorks" into Applications; on Linux make it executable and run it: `chmod +x TokenWorks-*.AppImage`.
2. **First launch.** The app downloads and verifies a signed configuration from the school server, then shows the sign-in page.
3. **Sign in.** Click "Sign in with USTC Unified Identity", finish in your browser, return to the app and pick a model at the bottom right of the input box.

> [!TIP]
> The school model gateway only accepts campus IP ranges. Off campus, connect to the [iWAN campus tunnel](https://mail.ustc.edu.cn/notice/iwan/) first; the bottom left of the app shows your network status.

## FAQ

<details>
<summary><b>What should I know when upgrading from 0.2.109 or earlier?</b></summary>

0.2.201 changed the base and needs one full install: older versions first update to 0.2.109 inside the app, then install the new version when prompted. On Windows keep the default location or pick an empty folder, not the old install folder; the old program is removed after the import finishes. Old conversations are imported after the first sign-in and the old data is left as it was; account sign-in, the mail app password and the WeChat binding need to be set up again. See the [0.2.201 release notes](docs/releases/0.2.201.md).

</details>

<details>
<summary><b>Windows blocks the download or the installer</b></summary>

- Edge says the file "isn't commonly downloaded": in the download bar click "…" → "Keep" → "Keep anyway".
- A blue SmartScreen window appears: click "More info" → "Run anyway" and check the publisher is the University of Science and Technology of China. Windows may then scan for a few minutes and the desktop may stop responding meanwhile; just wait.
- 360, Huorong, Kaspersky or other security software blocks it: first check under the installer's Properties → Digital Signatures that the signer is the University of Science and Technology of China, then add the install folder and the data folder `%APPDATA%\tokenworks-desktop-harness` to the trusted or excluded list, restore the blocked items and retry.
- On some computers 360's protection driver causes a blue screen at launch: update 360 to the latest version and add the trusted folders above; if it still happens, quit 360 while using TokenWorks.

</details>

<details>
<summary><b>On Windows the app closes right after opening</b></summary>

If no window appears or it closes at once, and Event Viewer shows 词元工坊.exe with exception code `0x80000003`, the install folder lacks the read permission that the Windows sandbox needs; some computers, including a clean Windows 11, are like this. From 0.2.205 the installer grants it. On earlier versions run this line in Command Prompt, then open the app again:

```bat
icacls "%LOCALAPPDATA%\Programs\tokenworks-desktop" /grant "*S-1-15-2-1:(OI)(CI)(RX)" "*S-1-15-2-2:(OI)(CI)(RX)" /T
```

</details>

<details>
<summary><b>The window looks like stock DeepSeek, with no university sign-in</b></summary>

If DeepSeek Harness is also installed and the `DSH_HOME` environment variable is set, 0.2.204 and earlier open that profile. From 0.2.205 it is ignored. On earlier versions delete the user variables `DSH_HOME` (and `DSH_DESKTOP_USER_DATA_DIR`, if present) under System → Advanced system settings → Environment Variables, then open the app again.

</details>

<details>
<summary><b>The window is black or blank</b></summary>

If the title bar is fine but the page stays black or white after reopening, the graphics driver is the usual cause. On Windows right-click the desktop shortcut → Properties, add a space and `--disable-gpu` at the end of Target, and start from that shortcut. If it persists, export a diagnostics bundle from Settings → About and attach it to a [feedback issue](https://git.ustc.edu.cn/wangfeng/tokenworks/-/issues/new).

</details>

<details>
<summary><b>What does Linux need?</b></summary>

An unlocked keyring such as gnome-keyring to store sign-in credentials. Tested on Ubuntu 22.04 / 24.04 (GNOME, MATE); feedback on other distributions and desktops is welcome. Hardware acceleration is off by default in virtual machines, WSL and hosts without a GPU.

</details>

<details>
<summary><b>Is my data uploaded?</b></summary>

Your material stays in the local workspace you choose. Model generation, literature search and web access need the network; while doing a task, relevant file content may be sent to the selected model.

Conversations, local memory and settings are kept on this computer and are not separated by sign-in. People sharing a computer should each use their own system account; when a different USTC account signs in, TokenWorks shows a notice and automatically removes the previous account's WeChat link and mailbox app password.

Automatic error reports send the error type, reason code, version and system information together with a randomly generated install ID; when you are signed in they are linked to your account (the server keeps only a hash of the account, not your staff or student ID). They contain no conversations, files or paths, and can be turned off in Settings → General.

"Send to USTC for triage" uploads the complete model request that failed: the whole conversation and tool calls up to that point, the system prompt, memory and tool definitions (up to about 1 MB), including file content and file paths that tools read. It is uploaded only after you review and confirm it.

Some features send content to services outside the university: the WeChat link relays messages and files through Tencent; web search sends the query to Bing or Baidu; literature search contacts arXiv, DBLP and doi.org. Local memory is on by default and stored on this computer, and recalled memories are sent to the model with the conversation; type `/memories off` in a conversation to turn it off.

</details>

<details>
<summary><b>I never get the new version</b></summary>

Click "Check for updates" in Settings → About. If it still stays on the old version, download and run the installer above; your sessions are kept. If Windows asks you to "choose an empty folder", you picked the old install folder; switch back to the default location or another empty folder.

</details>

---

The sections below are for developers and maintainers. Contributors, start with the [contribution guide](CONTRIBUTING.md) (Chinese).

## How it works

TokenWorks is built directly on the official [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) desktop: one pinned official commit (`desktop.lock.json`), a USTC patch (`edition/desktop/deepseek.patch`), and the USTC brand, sign-in, models and plugins in this repository. Releases up to 0.2.109 were an institutional edition of [EduWork](https://github.com/ecnu/EduWork); some bundled components still come from it, registered in `tools/upstream/SOURCES.json`.

```mermaid
flowchart TD
    DSH["Official DeepSeek Harness desktop<br/>desktop shell, agent runtime and plugin system"] --> TW["TokenWorks<br/>USTC patch, brand, sign-in, models and plugins"]
    TW --> NIC["Network Information Center<br/>Unified Identity · LLM platform"]
```

From first launch to the first reply:

```mermaid
sequenceDiagram
    participant App as TokenWorks
    participant Config as School configuration service
    participant IdP as Unified Identity
    participant GW as LLM gateway
    App->>Config: Download and verify the signed configuration (sign-in parameters, client ID)
    App->>IdP: OIDC sign-in (PKCE) in the system browser
    App->>Config: Request bootstrap with the token for the gateway address and model list
    App->>GW: Call school models
```

The installer contains no school sign-in parameters; changing them only needs a newly signed configuration, not a new installer.

## Upstream versions

| Component | Version | Lock |
| --- | --- | --- |
| [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (DSH) official desktop | 0.3.0-rc.3 (commit `181d6850`) + USTC patch `edition/desktop/deepseek.patch` | `desktop.lock.json` |
| Electron | 44.11.5 | `pnpm-lock.yaml` and `pnpm-workspace.yaml` in the USTC patch; per-platform archive SHA-256 in `desktop.lock.json` |
| Node.js (bundled runtime) | 24.24.0 | `desktop.lock.json`, `scripts/primary-runtime/lock.json` in the patch |
| Python (bundled runtime) | 3.12.16 (python-build-standalone 20261201) | `scripts/primary-runtime/lock.json` in the patch |
| Chrome for Testing (bundled browser) | 159.0.8154.107 | `edition/desktop/media-browser.lock.json` |

`desktop.lock.json` is authoritative; published packages are checked against their release receipts and on-device acceptance. Update this table with every upstream upgrade. Releases up to 0.2.109 were built on the EduWork core; see their release notes.

This table describes the 0.3.3 release baseline. Three stable installer links always point to the latest release; see the [deployment guide](docs/DEPLOY-RUNBOOK.md#74-固定安装包下载入口).

## Documentation

| Document | Contents |
| --- | --- |
| [docs/README_EN.md](docs/README_EN.md) | Documentation index |
| [docs/FEATURES.md](docs/FEATURES.md) | Bundled features, skills and conditions |
| [docs/BACKLOG.md](docs/BACKLOG.md) | Open issues, backlog and pending acceptance |
| [docs/releases/](docs/releases/) | Release notes |
| [docs/official-desktop/CICD.md](docs/official-desktop/CICD.md) · [docs/DEPLOY-RUNBOOK.md](docs/DEPLOY-RUNBOOK.md) | Build, signing, release and server deployment |
| [docs/THIRD_PARTY_PLUGINS.md](docs/THIRD_PARTY_PLUGINS.md) | Reviewing and locking community plugins |
| [edition/desktop/README.md](edition/desktop/README.md) · [tokenworks-bootstrap](edition/plugins/tokenworks-bootstrap/README_EN.md) | Bundled and signed configuration, the bootstrap plugin |
| [AGENTS.md](AGENTS.md) | Contributing: layout, change and release flow, security rules |

From 0.2.201 releases are built on the official DeepSeek desktop; building, signing and publishing are described in [docs/official-desktop/](docs/official-desktop/CICD.md), and migration from older versions in [docs/ops/MIGRATION-201.md](docs/ops/MIGRATION-201.md). `docs/CICD.md` describes the old flow used up to 0.2.109.

## License and credits

The code in this repository is MIT licensed; upstream components keep their own licenses. Thanks to the [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) community and [EduWork](https://github.com/ecnu/EduWork) (East China Normal University).

- **Nuozi Pet** (`edition/pet-skins/nuozi/`) is **not MIT**: Nuozi Pet © [@JP-Shi](https://github.com/JP-Shi) (JP-Alan, School of Microelectronics, USTC). Assets are CC BY-NC-ND 4.0; the author's [LICENSE](edition/pet-skins/nuozi/LICENSE) grants USTC TokenWorks alone a named exception to embed and redistribute it as a built-in companion. See [docs/NUOZI-PET.md](docs/NUOZI-PET.md).
- **Mermaid rendering** (`edition/plugins/dsh-mermaid/`): the community plugin [dsh-mermaid](https://github.com/AKS1st/dsh-mermaid) (MIT, © dsh-mermaid contributors); the build adds [mermaid](https://github.com/mermaid-js/mermaid) 12.4.1 (MIT). See [docs/MERMAID.md](docs/MERMAID.md).
- **`/btw`**: the community plugin [@michengai/dsh-btw](https://github.com/MichengAI/dsh-btw) (Apache-2.0).
- **Remaining quota** (`edition/plugins/tokenworks-usage/`): adapted from the standalone plugin `@unchen/dsh-tokenworks-usage` (MIT, © unchen) and maintained with the distribution.
