# tokenworks-skins

[中文](README.md)

Built-in color schemes for TokenWorks. In Settings → General, the **Color scheme** row right after Appearance offers **DSH Original**, **USTC Blue** (default), **Lake Teal** and **Sakura**. The cards use the Appearance row's styling with the swatch and name side by side at about half its height, in two rows of two.

## What changes

A scheme overrides the accent, the primary button and surface tokens such as the frame, bubbles, code blocks and cards; body text and neutral backgrounds keep the DSH defaults. DSH declares its color variables on every element under `body *`, so the scheme does too. Every color has a light and a dark value, so schemes combine freely with Light, Dark or System. The default USTC Blue is minimalist white in light mode (neutral light-grey frame and sidebar, pure white canvas, ink primary button, USTC blue only as an accent) and keeps its original palette in dark mode:

| Tokens | Role |
| --- | --- |
| `--dsw-alias-state-business-primary`, `--dsw-alias-link`, `--dsw-alias-brand-primary-new-colorprimary-new-color` | Accent: send button, focus ring, badge text, links, brand mark |
| `--dsw-alias-button-info-fill`, `--dsw-alias-button-info-hover` | Primary buttons (send and others) and their hover; dark mode follows DSH with a lighter fill and a darker hover |
| `--dsw-static-deepseek-50/400/500`, `--dsw-alias-label-deep-diving(-shimmer)` | DSH's built-in blue ramp and the deep-thinking label |
| `--dsw-alias-state-business-tertiary` | Accent wash: badges, selected file |
| `--dsw-specific-sidebar-fill` | Frame: left sidebar and the Windows title bar |
| `--dsw-specific-sidebar-nav-item-active`, `--dsw-specific-sidebar-nav-item-active-accent` | Sidebar selection (plain and accented) |
| `--dsw-specific-bubble`, `--dsw-specific-bubble-highlight` | User message bubble and highlight |
| `--dsw-alias-markdown-inline-code`, `--dsw-alias-markdown-code-block`, `--dsw-alias-markdown-code-block-banner` | Inline code, code block and its banner background |
| `--dsw-alias-card-fill`, `--dsw-alias-card-fill-hover` | Card background and its hover background |

The layout (frame, content card, corner radii) stays as DSH draws it. Values live in `lib/skins.js`; tests require accent text contrast of at least 4.5:1 on the content background and body text of at least 7:1 on tinted surfaces.

## How it works

- Host: `skin` is a volatile setting saved under the entry id `tokenworks-skins` in `cordis.patch.yml`. Every index response gets the stylesheet for all schemes (keyed by `<html data-tw-skin>`) and a one-line boot script, so the saved scheme is already active before plugins load and the default palette never flashes.
- Client: registers the Color scheme row in Settings → General. A click switches `<html data-tw-skin>` at once and writes the setting, reverting to the saved value if the write fails. The boot attribute is left alone until settings load; unloading the plugin restores the default palette.

## Development

```bash
npm install && npm test && npm run typecheck
npm run build   # rebuild lib/client.js from src/client.ts (run npm ci --prefix tools/build/client-bundles --ignore-scripts first); the output is committed and CI checks the two match
```

`lib/client.js` is generated from `src/client.ts` and committed; delete `node_modules` and `package-lock.json` before committing.
