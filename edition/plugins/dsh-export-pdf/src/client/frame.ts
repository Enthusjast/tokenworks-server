/**
 * Print document assembly.
 *
 * The transcript is cloned into a hidden, same-origin frame rather than
 * restyled in place: the frame has no app shell, no fixed viewport, and no
 * scrollport, so nothing has to be hidden, unclamped, or restored afterwards.
 * The host document is never mutated, which also means a failed or cancelled
 * print cannot leave the UI in a half-exported state.
 *
 * Text stays selectable: the clone keeps the app's own stylesheets, and the
 * browser's print path emits a real text layer (no rasterization).
 */

import { PRINT_CSS } from './print-css.ts'

/** A4 at 96 dpi: the frame is laid out at the paper width so the preview does not rescale. */
const FRAME_WIDTH_PX = 794
/** Off-screen seat: the frame must be laid out to print, so it cannot be `display: none`. */
const FRAME_OFFSET_PX = -20000
/** Upper bound on waiting for fonts and images before printing anyway. */
const SETTLE_TIMEOUT_MS = 8000
/** Upper bound on the print dialog: a cancelled dialog may never report `afterprint`. */
const DIALOG_CAP_MS = 300000
/** Grace period between a settled dialog and tearing the frame down. */
const REMOVAL_DELAY_MS = 1000

/** Element carrying the exported content inside the frame. */
const DOC_CLASS = 'dsh-export-doc'
let cloneSeq = 0

/**
 * Print the conversation region rooted at `root`.
 *
 * Resolves once the print dialog settles (or the cap expires); the frame is
 * torn down afterwards.
 * @param root - the rendered conversation region to clone.
 * @returns completion of the print hand-off.
 * @throws {Error} when the frame document cannot be created.
 */
export async function printRegion(root: HTMLElement): Promise<'printed' | 'saved' | 'cancelled'> {
  const desktop = (window as Window & {dshDesktop?: {saveConversationPdf?(): Promise<boolean>}}).dshDesktop
  if (desktop?.saveConversationPdf) {
    // Only the cloned transcript participates in the native PDF print layout.
    // Namespace cloned IDs so SVG markers/gradients/clipPaths never resolve to
    // the original hidden nodes earlier in document order.
    const transcript = buildRegion(document, root, `dsh-pdf-${++cloneSeq}-`)
    transcript.inert = true
    const style = document.createElement('style')
    style.textContent = `
      @media screen { body > .dsh-export-doc { position: fixed; left: -20000px; width: 794px; pointer-events: none } }
      @media print {
        ${PRINT_CSS}
        html, body { display: block !important; position: static !important; max-height: none !important }
        body > :not(.dsh-export-doc) { display: none !important }
      }`
    document.head.appendChild(style)
    document.body.appendChild(transcript)
    let dark = false
    const printTheme = () => {
      dark = document.body.hasAttribute('data-ds-dark-theme')
      if (dark) document.body.removeAttribute('data-ds-dark-theme')
    }
    const restoreTheme = () => {
      if (dark) document.body.setAttribute('data-ds-dark-theme', '')
      dark = false
    }
    window.addEventListener('beforeprint', printTheme, {once:true})
    window.addEventListener('afterprint', restoreTheme, {once:true})
    try {
      await settle(window, document, transcript)
      return await desktop.saveConversationPdf() ? 'saved' : 'cancelled'
    } finally {
      window.removeEventListener('beforeprint', printTheme)
      window.removeEventListener('afterprint', restoreTheme)
      restoreTheme()
      transcript.remove()
      style.remove()
    }
  }
  const frame = createFrame()
  let handedOff = false
  try {
    const doc = await frameDocument(frame)
    const win = doc.defaultView
    if (win === null) throw new Error('export-pdf: frame has no window')
    adoptDocument(document, doc)
    doc.body.appendChild(buildRegion(doc, root))
    doc.head.appendChild(printStyle(doc))
    await settle(win, doc)
    // Arm the teardown before printing: a blocking `print()` would otherwise
    // leave no listener behind when the dialog closes.
    armTeardown(frame, win)
    handOff(win)
    handedOff = true
    return 'printed'
  } finally {
    // A failure before the hand-off owns no dialog, so the frame goes now.
    if (!handedOff) removeLater(frame)
  }
}

/**
 * Create the off-screen frame.
 * @returns the frame, already attached so it has a document.
 */
function createFrame(): HTMLIFrameElement {
  const frame = document.createElement('iframe')
  frame.setAttribute('aria-hidden', 'true')
  frame.setAttribute('tabindex', '-1')
  frame.setAttribute('data-dsh-export-frame', '')
  frame.style.position = 'fixed'
  frame.style.top = '0'
  frame.style.left = `${FRAME_OFFSET_PX}px`
  frame.style.width = `${FRAME_WIDTH_PX}px`
  frame.style.height = '1123px'
  frame.style.border = '0'
  frame.style.margin = '0'
  frame.style.padding = '0'
  document.body.appendChild(frame)
  return frame
}

/**
 * Read the frame's document, tolerating an engine that attaches it on the next task.
 * @param frame - the attached frame.
 * @returns the frame document.
 * @throws {Error} when no document appears.
 */
async function frameDocument(frame: HTMLIFrameElement): Promise<Document> {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const doc = frame.contentDocument
    if (doc !== null && doc.body !== null) return doc
    await new Promise<void>(resolve => setTimeout(resolve, 10))
  }
  throw new Error('export-pdf: frame document unavailable')
}

/**
 * Give the frame the host's stylesheets, attributes, and base URL, minus the
 * dark palette: a document is printed on white regardless of the screen theme.
 * @param source - the host document.
 * @param target - the frame document.
 */
function adoptDocument(source: Document, target: Document): void {
  const html = target.documentElement
  for (const attribute of Array.from(source.documentElement.attributes)) {
    if (attribute.name === 'style') continue
    html.setAttribute(attribute.name, attribute.value)
  }
  html.style.colorScheme = 'light'

  const body = target.body
  for (const attribute of Array.from(source.body.attributes)) {
    if (attribute.name === 'style' || attribute.name === 'data-ds-dark-theme') continue
    body.setAttribute(attribute.name, attribute.value)
  }
  // Font size and family axes live as custom properties on the host body.
  const hostStyle = source.body.getAttribute('style')
  body.setAttribute('style', `${hostStyle === null ? '' : `${hostStyle};`}color-scheme: light`)

  const base = target.createElement('base')
  base.href = source.baseURI
  target.head.appendChild(base)

  for (const node of Array.from(source.head.children)) {
    if (node.tagName === 'STYLE' || (node.tagName === 'LINK' && node.getAttribute('rel') === 'stylesheet')) {
      target.head.appendChild(node.cloneNode(true))
    }
  }
}

/**
 * Clone the conversation region and cut it down to the transcript column.
 * @param doc - the frame document that owns the clone.
 * @param root - the host's conversation region.
 * @returns the wrapper element to append to the frame body.
 */
function buildRegion(doc: Document, root: HTMLElement, idPrefix?: string): HTMLElement {
  const container = doc.createElement('div')
  container.className = DOC_CLASS
  const region = root.cloneNode(true) as HTMLElement
  pruneToFlow(region)
  stripChrome(region)
  primeImages(region)
  if (idPrefix !== undefined) namespaceClonedIds(region, idPrefix)
  container.appendChild(region)
  return container
}

function namespaceClonedIds(region: HTMLElement, prefix: string): void {
  const idMap = new Map<string, string>()
  const withIds: Element[] = []
  if (region.id) withIds.push(region)
  for (const el of Array.from(region.querySelectorAll('[id]'))) withIds.push(el)
  for (const el of withIds) {
    const oldId = el.getAttribute('id')
    if (!oldId) continue
    const nextId = `${prefix}${oldId}`
    idMap.set(oldId, nextId)
    el.setAttribute('id', nextId)
  }
  if (idMap.size === 0) return

  const rewriteUrlRefs = (value: string): string => value.replace(
    /url\(\s*(['"]?)#([^)'"\s]+)\1\s*\)/giu,
    (match, quote: string, id: string) => {
      const mapped = idMap.get(id)
      return mapped === undefined ? match : `url(${quote}#${mapped}${quote})`
    },
  )

  const elements: Element[] = [region, ...Array.from(region.querySelectorAll('*'))]
  for (const el of elements) {
    for (const attr of Array.from(el.attributes)) {
      const name = attr.name
      const value = attr.value
      if ((name === 'href' || name === 'xlink:href') && value.startsWith('#')) {
        const mapped = idMap.get(value.slice(1))
        if (mapped !== undefined) {
          if (attr.namespaceURI) el.setAttributeNS(attr.namespaceURI, name, `#${mapped}`)
          else el.setAttribute(name, `#${mapped}`)
        }
      } else if (name === 'for') {
        const mapped = idMap.get(value)
        if (mapped !== undefined) el.setAttribute(name, mapped)
      } else if (name === 'aria-labelledby' || name === 'aria-describedby' || name === 'headers') {
        const tokens = value.split(/\s+/u)
        let changed = false
        const rewritten = tokens.map((token) => {
          const mapped = idMap.get(token)
          if (mapped === undefined) return token
          changed = true
          return mapped
        })
        if (changed) el.setAttribute(name, rewritten.join(' '))
      } else if (/url\(/iu.test(value)) {
        const rewritten = rewriteUrlRefs(value)
        if (rewritten !== value) el.setAttribute(name, rewritten)
      }
    }
    if (el.tagName.toLowerCase() === 'style' && el.textContent) {
      const nextCss = rewriteUrlRefs(el.textContent).replace(
        /#([^\s,.:>+~[\](){};'"/\\]+)/gu,
        (match, id: string) => {
          const mapped = idMap.get(id)
          return mapped === undefined ? match : `#${mapped}`
        },
      )
      if (nextCss !== el.textContent) el.textContent = nextCss
    }
  }
}

/**
 * Keep only the chain from the region root down to the transcript flow.
 *
 * The region also hosts the Turn rail and other floats; a structural cut does
 * not depend on their class names.
 * @param region - the cloned region.
 */
function pruneToFlow(region: HTMLElement): void {
  const flow = region.querySelector('[data-chat-flow]')
  if (flow === null) return
  let node: Element = flow
  while (node !== region) {
    const parent: Element | null = node.parentElement
    if (parent === null || !region.contains(parent)) return
    for (const sibling of Array.from(parent.children)) {
      if (sibling !== node) sibling.remove()
    }
    node = parent
  }
}

/**
 * Drop pointer-only chrome that has no textual content of its own.
 * @param region - the cloned region.
 */
function stripChrome(region: HTMLElement): void {
  for (const node of Array.from(region.querySelectorAll('[role="tooltip"], [role="menu"], [data-chat-turn-spacer]'))) {
    node.remove()
  }
  for (const button of Array.from(region.querySelectorAll('button'))) {
    if (button.textContent.trim() !== '') continue
    // Markdown images are wrapped in a preview button, and the image is the
    // content, not the control: removing the wrapper would delete the picture.
    if (button.querySelector('img') !== null) continue
    if (button.querySelector('svg') === null) continue
    button.remove()
  }
}

/**
 * Ask every cloned image to load now.
 *
 * The frame never becomes visible, and a deferred image inside an off-screen
 * document may never start loading; the settle step would then time out and
 * print the document with empty boxes.
 * @param region - the cloned region.
 */
function primeImages(region: HTMLElement): void {
  for (const image of Array.from(region.querySelectorAll('img'))) {
    if (image.getAttribute('loading') !== null) image.setAttribute('loading', 'eager')
    image.setAttribute('decoding', 'sync')
  }
}

/**
 * Append the package's paper stylesheet after the app's own sheets.
 * @param doc - the frame document.
 * @returns the style element to append.
 */
function printStyle(doc: Document): HTMLStyleElement {
  const style = doc.createElement('style')
  style.setAttribute('data-dsh-export-style', '')
  style.textContent = PRINT_CSS
  return style
}

/**
 * Wait for fonts, images, and two frames, bounded by {@link SETTLE_TIMEOUT_MS}.
 * @param win - the frame window.
 * @param doc - the frame document.
 * @returns completion of the wait.
 */
async function settle(win: Window, doc: Document, scope?: ParentNode): Promise<void> {
  const cleanups: Array<() => void> = []
  const targetImages = scope !== undefined ? Array.from(scope.querySelectorAll('img')) : Array.from(doc.images)
  const images = targetImages.map(image => image.complete
    ? Promise.resolve()
    : new Promise<void>((resolve) => {
      const finish = (): void => {
        image.removeEventListener('load', finish)
        image.removeEventListener('error', finish)
        resolve()
      }
      cleanups.push(finish)
      image.addEventListener('load', finish)
      image.addEventListener('error', finish)
    }))
  const fonts = doc.fonts === undefined ? Promise.resolve() : doc.fonts.ready
  const work = Promise.all([fonts, ...images, frames(win, 2)]).then(() => 'settled' as const)
  let timer: ReturnType<Window['setTimeout']> | undefined
  const cap = new Promise<'capped'>((resolve) => {
    timer = win.setTimeout(() => { resolve('capped') }, SETTLE_TIMEOUT_MS)
  })
  try {
    if (await Promise.race([work, cap]) === 'capped') {
      // Printing anyway is better than refusing: a slow font must not block an
      // export. The warning names the one case a reader would notice on paper.
      console.warn('[export-pdf] print document did not settle in time; fonts or images may be missing')
    }
  } finally {
    if (timer !== undefined) win.clearTimeout(timer)
    for (const cleanup of cleanups) cleanup()
  }
}

/**
 * Wait for `count` animation frames in one window.
 * @param win - the window whose frames to await.
 * @param count - number of frames.
 * @returns completion of the frames.
 */
function frames(win: Window, count: number): Promise<void> {
  return new Promise((resolve) => {
    let remaining = count
    const step = (): void => {
      remaining -= 1
      if (remaining <= 0) {
        resolve()
        return
      }
      win.requestAnimationFrame(step)
    }
    win.requestAnimationFrame(step)
  })
}

/**
 * Hand the frame to the browser print path.
 *
 * Chrome blocks until the dialog closes, so returning is itself the signal that
 * the run is over. Engines that return early leave the dialog open; the run is
 * still finished from the user's point of view, and {@link armTeardown} keeps
 * the frame alive until the dialog reports.
 * @param win - the frame window.
 * @throws {Error} when the engine refuses to print.
 */
function handOff(win: Window): void {
  win.focus()
  win.print()
}

/**
 * Remove the frame once the dialog settles, or after the cap when it never reports.
 * @param frame - the frame to remove.
 * @param win - the frame window that carries `afterprint`.
 */
function armTeardown(frame: HTMLIFrameElement, win: Window): void {
  let dropped = false
  const drop = (): void => {
    if (dropped) return
    dropped = true
    win.removeEventListener('afterprint', drop)
    setTimeout(() => { frame.remove() }, REMOVAL_DELAY_MS)
  }
  win.addEventListener('afterprint', drop)
  win.setTimeout(drop, DIALOG_CAP_MS)
}

/**
 * Tear the frame down once the dialog had time to spool.
 * @param frame - the frame to remove.
 */
function removeLater(frame: HTMLIFrameElement): void {
  setTimeout(() => { frame.remove() }, REMOVAL_DELAY_MS)
}
