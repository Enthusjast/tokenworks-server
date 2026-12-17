# About and plugin origins

[中文](README.md)

Adds About through the official settings.section slot. It displays the TokenWorks version, runtime components, capability environments and package origins. Branding uses settings.about.brand; enabled state comes from official pluginInventory. The build receipt distinguishes official, distribution-maintained, locked community and user-installed packages. A namespace alone never makes a user-installed package bundled.

Project and feedback links point to the school repository. Feedback includes only public product/version/platform/DSH facts, never paths, configuration, logs or credentials, and does not submit an issue. Development builds do not connect to software update feeds. The official Plugins page continues to own plugin installation and configuration.

Official controls, theme aliases and injected state are used. Reconnection discards stale results and reads again; failures offer explicit retry. Chinese/English and light/dark follow application settings.

Build with tools/Build-Desktop.ps1 and check with tools/Check-Campus.ps1. The retained about-browser.mjs regression uses real React/store code with synthetic remote data and a simple button substitute; it does not constitute real-app acceptance. Chinese/light, English/dark, version details and 26 distribution plus 5 community packages were inspected in the real development app on 2026-11-04. Final installer acceptance remains pending. Source, licenses and independent review are recorded in NOTICE and docs/audits/plugins/@chatecnu-work__dsh-client-ui-component-inventory.md.
