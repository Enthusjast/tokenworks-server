# Phone remote (desktop bridge plugin)

[中文](README.md)

Lets TokenWorks Mobile, signed in with the same school account, follow sessions on this computer, start tasks and answer approvals and questions, end-to-end encrypted through the school relay. Design: [docs/planning/MOBILE-BRIDGE.md](../../../docs/planning/MOBILE-BRIDGE.md); protocols live in the tokenworks-mobile repository under `docs/protocol/`.

- **Phone app or WeChat, at most one.** Settings lists "Remote control" and "WeChat control" next to each other. Remote control is the switch "Allow the USTC phone app to control this computer". WeChat control is registered by this plugin: with WeChat on it shows WeChat's own settings (embedded as they are; the WeChat plugin is not modified), with WeChat off it shows the state and a button to switch back, so the entry never disappears. Only the phone app connects to the relay, and turning it on turns the WeChat plugin off through the official plugin manager; turning WeChat on or the switch off disconnects at once; anything that stops the other side asks first. Existing users who signed in to WeChat start on WeChat, everyone else on off (design §16). Until the school opens remote for this client neither page shows, WeChat is left alone and keeps its own settings page.
- **Every new phone needs one "Trust" click at the computer**, after comparing the 6-digit code on both screens. No automatic enrolment; phones cannot approve each other. Phones can be removed one by one.
- **Losing the phone connection, locking the phone or backgrounding the app never stops a turn on the computer.** Messages go through the in-process `sessionController.prompt`; turns belong to the computer, and a reconnecting phone catches up with `sinceSeq`.
- **Approvals and questions appear on the computer and on every connected phone; the first answer wins.** A disconnected phone simply stops receiving them; the plugin never answers on its behalf.
- **Tasks started from a phone must go through approvals.** Sessions that skip approvals (or use the `auto` preset) refuse phone messages unless the workspace is opened up in Settings. Terminal, files, plugins, settings and permissions stay computer-only.
- The computer's two private keys are wrapped with the system credential store (Electron `safeStorage`, through the desktop services plugin) before they touch disk; remote cannot be turned on without it.
- A local audit log under `tokenworks-remote/audit/` records which phone did what and when, never content; kept for 180 days.

Update the shared packages with `scripts/sync-vendor.mjs` (needs Rust 1.88.0 and wasm-bindgen 0.2.130); run tests with `npm --prefix edition/plugins/tokenworks-remote test`.
