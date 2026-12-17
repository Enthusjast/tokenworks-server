/**
 * Host half of the Session print export: an empty registration shell.
 *
 * Every behavior lives in the browser bundle (`./client`): the trigger is a
 * client command contribution, the print document is assembled from the
 * rendered DOM, and nothing is written to disk by the Host. The Loader row
 * still has to exist, because the client-module scan only serves
 * `lib/client.js` for packages that are live Loader entries.
 */

import type { Context } from '@deepseek-ai/cordis'

/** Stable Cordis plugin name (matches the package manifest). */
export const name = 'export-pdf'

/**
 * Host entry: contributes no service, route, or tool.
 * @param _ctx - host root context (unused).
 */
export function apply(_ctx: Context): void {
  // Intentionally empty — see the module comment.
}
