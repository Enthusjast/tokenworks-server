# Third-party notices

[简体中文](THIRD_PARTY_NOTICES.md) | **English**

`dsh-oidc` uses Mulan PSL v2 for original contributions and preserves historical MIT grants ([scope](LICENSING.md)) and interoperates with the following directly declared packages. Exact versions are recorded in `desktop.lock.json / official pnpm-lock.yaml`; transitive dependency license files remain in their distributed packages.

## Runtime peers (not copied into this repository)

- DeepSeek Harness packages `0.2.2-alpha.3` and `@deepseek-ai/cordis` `4.0.6-alpha.2` — MIT, Copyright (c) 2026 DeepSeek, <https://github.com/deepseek-ai/deepseek-harness>
- `@earendil-works/pi-ai` `1.3.0` — MIT, <https://github.com/earendil-works/pi>
- React `18.x` — MIT, Copyright (c) Facebook, Inc. and its affiliates, <https://github.com/facebook/react>

This repository uses public package APIs and does not vendor their source. Their presence as peer dependencies does not imply endorsement of this project.

## Code embedded in the browser artifact

The generated `lib/client.js` bundles Zod:

### Zod 4.4.3

MIT License

Copyright (c) 2025 Colin McDonnell

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

Source: <https://github.com/colinhacks/zod>

## Development-only tools

The lock pins the DSH 0.2.2-alpha.3 test closure plus tsdown (MIT), TypeScript and Playwright Core (Apache-2.0), Ajv (MIT), YAML (ISC), and React types (MIT). Development tools are not copied into the published runtime files. Playwright Core does not download browser binaries during installation.


`fast-sha256@1.3.0`, reached through pi-ai → Anthropic SDK → standardwebhooks, declares Unlicense. Its distributed LICENSE grants copying, modification and distribution and disclaims warranty. The license check records a package/version-specific exception, not a blanket waiver for unknown licenses; no source is copied into this repository.


The development-only official DSH Host includes LibreOffice Kit (MPL-2.0) and sharp/libvips native packages (Apache-2.0 / LGPL-3.0-or-later). These packages are installed separately for Host tests and are not bundled in this plugin archive; their own license files remain with their packages.

The Windows school build checks the actual installed dependency closure against the reviewed license list. lru-cache 11.5.1 uses BlueOak-1.0.0; its distributed LICENSE.md permits redistribution with the license text or https://blueoakcouncil.org/license/1.0.0. Original dependency license files must remain in the installer.
