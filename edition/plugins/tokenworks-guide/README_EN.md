# tokenworks-guide

[中文](README.md)

The bundled TokenWorks user guide, readable offline, and the first-run tour. Choose **User guide** from the account menu at the bottom left, or from the application menu at the top of the window (the app menu on macOS). The guide opens in an in-app panel; press Esc, use the close button or click outside to close it.

## Contents

| Path | Purpose |
| --- | --- |
| `guide/index.html` | Guide text: system fonts, no scripts, no network resources; web links open in the system browser |
| `guide/images/` | Screenshots (WebP), referenced as `images/…`. Two phone screenshots with demo data at present; the old desktop ones were withdrawn when 0.2.201 moved to the new base |
| `lib/serve.js` | Read-only server for `guide/`: confined to the folder, rejects `..`, hidden files and unknown types; `nosniff` and a `default-src 'none'` CSP |
| `lib/index.js` | Registers the in-app route `/eduwork-user-guide/` (desktop requests reach the Host through `app://`); the EduWork shell detects it and adds User Guide to the application menu, which dispatches the window event `eduwork:open-user-guide` |
| `lib/serve.js` theme | The panel passes `?theme=light|dark` from the DSH appearance setting and the server writes `<html data-theme>`; the guide page runs no script |
| `src/client.ts`, `src/tour.ts` | Account menu entry, guide panel and first-run tour |

## First-run tour

After the first successful sign-in (the account launcher carries `data-tokenworks-account="signed-in"`, set by tokenworks-bootstrap) the tour plays once in nine steps: welcome, new session, workspaces, composer, permissions and model, skills, file panel, account and campus network, user guide. A dimmed overlay highlights each target and the card sits to its right, then below, above or left. Arrow keys move between steps and Esc skips. Finishing or skipping writes `tourSeen` (a volatile setting saved under the entry id in `cordis.patch.yml`), so it does not play again; Replay tour in the guide panel shows it again. Unloading the plugin closes the tour without marking it seen.

DSH class names change between builds, so targets are found by aria labels (such as "Open right sidebar"), exact button text (such as "New Session", "Workspace Write") and stable attributes, in Chinese and English. A step whose target is missing centres its card over a dimmed window. Targets are defined in `STEPS` in `src/tour.ts`; after a DSH upgrade, walk through the tour on a test build and confirm each step highlights the right place.

## Updating the guide

Edit `guide/index.html`; it ships with the next client release. Blur names, student numbers and other personal details in screenshots first. Use WebP about 2000 pixels wide, under 200 KB each.

## Development

```bash
npm install && npm test && npm run typecheck
npm run build   # rebuild lib/client.js from src/client.ts (run npm ci --prefix tools/build/client-bundles --ignore-scripts first); the output is committed and CI checks the two match
```

`lib/client.js` is generated from `src/client.ts` and committed; delete `node_modules` and `package-lock.json` before committing.
