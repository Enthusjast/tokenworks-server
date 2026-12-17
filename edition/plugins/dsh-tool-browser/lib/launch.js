// Start Chromium with its sandbox. Playwright leaves the sandbox off unless asked, and the bundled
// browser is a pinned build that does not update itself, so a page reaching a renderer bug would
// otherwise run as the user.
//
// Linux alone may lack a usable sandbox: Ubuntu 23.10 and later restrict unprivileged user namespaces,
// and an AppImage carries no setuid helper. There the launch is retried once without it and one warning
// is logged. Windows and macOS never fall back.
const SANDBOX_FAILURE = /sandbox|zygote|namespace|setuid|has been closed|failed to launch|exited|exit code/i

export async function launchSandboxed(launch, options, { platform = process.platform, warn = message => console.warn(message) } = {}) {
  try {
    return await launch({ ...options, chromiumSandbox: true })
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    if (platform !== 'linux' || !SANDBOX_FAILURE.test(message)) throw error
    warn(`[tool-browser] Chromium sandbox is unavailable on this Linux system; the managed browser started without it (${message.split('\n')[0].slice(0, 200)})`)
    return launch({ ...options, chromiumSandbox: false })
  }
}
