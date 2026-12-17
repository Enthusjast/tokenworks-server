# Desktop pet source

Extracted from EduWork school core commit `1d375d8834a91dca6d954d954cd0ba9850eaf5b5`: `packages/dsh-desktop-pet` 0.1.2, Electron pet and notification modules, desktop services, notification UI and tests. Original paths and hashes are in `tools/upstream/SOURCES.json`.

Code retains MulanPSL-2.0 and historical MIT notices. Dafeiyu artwork terms are in `skins/LICENSE`. Nuozi and Little Nico retain their own licenses in `edition/pet-skins`.

TokenWorks adapts the services to the official Loader and desktop, preserves dimensions during dragging, connects notification navigation, and maintains atomic settings writes. The private companion also provides the school configuration file picker.

The companion credential is passed once through an inherited process pipe, never through environment variables. Failed browser launches offer a native copy-link dialog without returning authorization URLs to the renderer.

EduWork Page and ECNU Huashi artwork and generators have been removed. Their generator-output test was removed with those generators; page clock and facing tests use generic fixtures. Image validation, lifecycle and notification coverage remain.

This copy is bundled with TokenWorks. Verification is recorded in [the build and verification](../../../docs/official-desktop/CICD.md).
