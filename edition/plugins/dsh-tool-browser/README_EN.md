# Browser and web search

[中文](README.md)

Bundled with TokenWorks, using the official web_search prompt, results and citations. Without DeepSeek search credentials, searches use Bing/Baidu through Chromium. Explicit credentials select the official DeepSeek provider; service failures remain visible. The school gateway key is never implicitly forwarded to DeepSeek search.

The single browser tool supports navigation, snapshots, clicks, filling, waiting, back, screenshots and tabs. Each session has its own page and persistent login directory under the active application's browser-profile/sessions; a login directory not launched for 30 days is removed when the application starts (nothing announces a deleted session, so profiles are aged out). Stopping an active call closes its browser; inspect the page again before acting. The sidebar browser shares neither pages nor login state with this tool.

The managed browser prefers a system Edge or Chrome and falls back to an offline bundle. If needed, it downloads the pinned Chrome for Testing shared with media rendering on first use and checks its SHA-256 against edition/desktop/media-browser.lock.json. Session profiles remain isolated. Visible windows and sensitive actions use the official permission flow. Navigation checks private addresses and DNS resolution before execution; a private origin the user confirmed is not asked about again in that session. Every request the browser makes is decided once more: when a redirect, script or link takes the page to this computer or a private network and that origin was not confirmed, the request is aborted, the page content is not given to the model, and the result names the address that was stopped. Playwright does not pass the hops of an HTTP 30x to the interceptor; there the page is taken off that address and its content withheld, but the request itself has been sent. The decision uses local name resolution: a failed or slow lookup, or an answer in a proxy's 198.18.0.0/15 fake-IP pool, passes so that ordinary pages keep loading behind a proxy; full access is unrestricted. Chromium starts with its sandbox (Playwright leaves it off by default); on Linux, when the sandbox is unavailable (restricted unprivileged user namespaces, an AppImage without a setuid helper), it falls back to no sandbox with one warning, while Windows and macOS never fall back. Web content remains untrusted; no arbitrary JavaScript execution tool is exposed.

Existing administrator overrides (EDUWORK_BROWSER_EXECUTABLE, CHATECNU_WORK_BROWSER_EXECUTABLE, DSH_MEDIA_BROWSER, CHATECNU_WORK_BROWSER_PROFILE) remain available. Default installations need none of them.

Run node --test edition/plugins/dsh-tool-browser/test/*.test.* with EDUWORK_TEST_RUNTIME set to the repository's absolute path for official-service integration coverage. node tools/probes/probe-browser-runtime.mjs <campus-directory> tests real Chromium through the official tool executor against synthetic local pages. See the [build and verification](../../../docs/CICD.md) for actual app and installer status, and [NOTICE.md](NOTICE.md) for origin and review scope.

## Confirmation before opening addresses after reading external content

Mail, web pages, search results and papers can contain instructions. After the session reads external content or receives a subagent result, normal permissions ask before browser navigation, web fetches and literature retrieval by URL. Exact links in the content and hosts the user confirmed in this session are exempt.

Auto review evaluates ordinary web actions per call. Approved calls proceed and denied calls follow the session approval policy. The managed browser still asks the user before navigating to an unconfirmed private origin and restricts private background requests. Automatic approval never marks a host as user-confirmed. Full access does not ask.

Resumed sessions check history for prior external reads. Seen links and host approvals live only in the current Agent's memory. Shell commands such as `curl` follow shell approval and sandbox policy.
