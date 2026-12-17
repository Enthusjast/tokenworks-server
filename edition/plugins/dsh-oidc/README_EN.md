# School OIDC adapter

[简体中文](README.md) | **English**

Extracted from the school-maintained EduWork source and maintained inside TokenWorks. It is bundled with the desktop installer and is not published to npm. The original package identity, protocols, MIT license and authentication tests are retained. The campus Host reads verified configuration; gateway keys remain in memory.

If the browser cannot open, the native dialog offers to copy the sign-in link. Paste it into a browser to continue the same login. Authorization URLs stay between the Host and desktop process, outside web APIs and logs.

Run tools/Build-Desktop.ps1 from the edition repository, then tools/Check-Campus.ps1. Checks use the official checkout and campus artifacts recorded in .local/desktop-build.json. The official pnpm lock pinned by desktop.lock.json supplies dependencies; do not run a separate npm install here.

Checks cover types, dependency pins, compiled client and Host behavior, authentication tests, schemas, documentation links, secrets and licenses. Dependency checks compare the pinned official commit plus the bundled school patch, rejecting additional lockfile or root dependency manifest changes. A temporary Git index leaves the working tree and staging area unchanged. Real sign-in is accepted in an isolated desktop application. See the edition build and verification record for current status and [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) for third-party notices.
