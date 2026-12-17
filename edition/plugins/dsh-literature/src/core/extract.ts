/**
 * Full-text extraction for the literature seam: in-memory gunzip+untar of the
 * arXiv source (tarball or single TeX), PDF text extraction via pdfjs-dist, HTML→Markdown via
 * turndown, and a lossy LaTeX→prose stripper for the readable summary.
 * @module @eduwork/dsh-literature/core/extract
 */

import { gunzipSync } from 'node:zlib'
import { entries as tarEntries } from 'tar'
import type { PDFDocumentLoadingTask } from 'pdfjs-dist/legacy/build/pdf.mjs'
import TurndownService from 'turndown'
import { gfm } from '@joplin/turndown-plugin-gfm'
import { parse } from 'node-html-parser'
import { LiteratureError } from './error.ts'
import type { LiteratureFulltextFile } from './types.ts'

/** Shared HTML→Markdown converter (stateless across calls). */
const turndown = new TurndownService({ headingStyle: 'atx', codeBlockStyle: 'fenced', bulletListMarker: '-' })
turndown.use(gfm)
turndown.remove(['script', 'style', 'noscript', 'nav', 'footer', 'header'])

/** File kinds extracted from a source tarball. */
const TEXT_EXTENSIONS = new Set(['tex', 'bib', 'bst', 'sty', 'cls', 'bbl', 'md', 'txt'])

/**
 * Whether a tarball path is safe to extract: not absolute and with no `..`
 * segment, so a hostile archive cannot escape the extraction directory.
 * @param path - the in-archive path.
 * @returns whether the path is safe.
 */
export function isSafeArchivePath(path: string): boolean {
  if (path.length === 0 || path.includes('\0') || path.includes('\\') || path.includes(':')) return false
  if (path.startsWith('/')) return false
  const segments = path.split('/')
  if (segments.some(segment => segment.length === 0 || segment === '..')) return false
  return segments.some(segment => segment !== '.')
}

/** Whether a tarball path is a text file worth keeping. */
function isTextPath(path: string): boolean {
  const dot = path.lastIndexOf('.')
  if (dot < 0) return false
  return TEXT_EXTENSIONS.has(path.slice(dot + 1).toLowerCase())
}

/** Classify a file path into the tool's kind vocabulary. */
function kindOf(path: string): LiteratureFulltextFile['kind'] {
  const dot = path.lastIndexOf('.')
  /* v8 ignore next -- extracted files always carry an extension, so the empty branch is unreachable */
  const ext = dot < 0 ? '' : path.slice(dot + 1).toLowerCase()
  if (ext === 'tex') return 'tex'
  if (ext === 'bib') return 'bib'
  if (ext === 'md' || ext === 'txt') return 'text'
  return 'other'
}

/**
 * Bounds on an unpacked source tarball (TokenWorks). The download is capped (100 MB by default) but a
 * gzip stream can expand a thousandfold, and the whole archive is held in memory.
 */
export interface SourceArchiveLimits {
  /** Maximum decompressed tar size in bytes. */
  readonly maxDecompressedBytes: number
  /** Maximum number of tar entries of any kind. */
  readonly maxEntries: number
  /** Maximum total bytes of the text files that are kept. */
  readonly maxTextBytes: number
}

/**
 * Defaults: 256 MiB decompressed is several times the largest real arXiv source (arXiv limits a submission
 * to about 50 MB, mostly figures that barely compress); 10,000 entries and 64 MiB of TeX, BibTeX and style
 * text are likewise far above any real paper.
 */
export const SOURCE_ARCHIVE_LIMITS: SourceArchiveLimits = {
  maxDecompressedBytes: 256 * 1024 * 1024,
  maxEntries: 10_000,
  maxTextBytes: 64 * 1024 * 1024,
}

/**
 * Decompress an arXiv source in memory, returning the safe text files of a
 * tarball keyed by their in-archive path, or a standalone TeX document as
 * `main.tex`. Keep the exported name for callers.
 * @param gzipBytes - the gzipped source bytes.
 * @param limits - bounds on the unpacked archive.
 * @returns text files by path.
 */
export function untarSource(gzipBytes: Uint8Array, limits: SourceArchiveLimits = SOURCE_ARCHIVE_LIMITS): Promise<Map<string, string>> {
  let decompressed: Buffer
  try {
    decompressed = gunzipSync(gzipBytes, { maxOutputLength: limits.maxDecompressedBytes })
  } catch (error: unknown) {
    if ((error as { code?: unknown } | null)?.code === 'ERR_BUFFER_TOO_LARGE') {
      throw new LiteratureError(`the downloaded source unpacks to more than ${limits.maxDecompressedBytes} bytes`, 'LITERATURE_EXTRACTION_FAILED', { cause: error })
    }
    throw new LiteratureError('the downloaded source is not a valid gzip archive', 'LITERATURE_EXTRACTION_FAILED', { cause: error })
  }
  // TokenWorks: tar finds a compression format by itself and would unpack a second layer without the cap above,
  // so a .tar.gz.gz could expand without bound. arXiv sends one gzip layer; refuse gzip or zstd inside it.
  // (tar reads brotli only by file name, and no name is passed.)
  if (startsWith(decompressed, NESTED_GZIP) || startsWith(decompressed, NESTED_ZSTD)) {
    throw new LiteratureError('the downloaded source is compressed twice', 'LITERATURE_EXTRACTION_FAILED')
  }
  const standalone = standaloneTex(decompressed)
  if (standalone !== undefined) {
    if (decompressed.byteLength > limits.maxTextBytes) throw new LiteratureError(`the text files in the downloaded source exceed ${limits.maxTextBytes} bytes`, 'LITERATURE_EXTRACTION_FAILED')
    return Promise.resolve(new Map([['main.tex', standalone]]))
  }
  return readTextEntries(decompressed, limits).catch((error: unknown) => {
    if (isExtractionFailure(error)) throw error
    throw new LiteratureError('the downloaded source could not be extracted', 'LITERATURE_EXTRACTION_FAILED', { cause: error })
  })
}

/**
 * Older e-prints can be one gzipped TeX file, not a tar archive (EduWork #274). Recognize conservative document
 * headers only; anything else goes to the archive parser and, if unusable, the caller's HTML/PDF fallback.
 * @param data - the decompressed source.
 * @returns the TeX text, or undefined when the data is not a standalone TeX document.
 */
function standaloneTex(data: Buffer): string | undefined {
  const text = data.toString('utf8')
  if (/[\u0000-\u0008\u000e-\u001f]/u.test(text)) return undefined
  const header = text.slice(0, 8192)
  const withoutComments = header.replace(/^[\t ]*%[^\r\n]*(?:\r?\n|$)/gmu, '').trimStart()
  if (/^\s*%&[a-zA-Z][\w-]*(?:\s|$)/u.test(header) || /^\\(?:documentclass|documentstyle|input|document)\b/u.test(withoutComments)) return text
  return undefined
}

function isExtractionFailure(error: unknown): boolean {
  return error instanceof LiteratureError && error.code === 'LITERATURE_EXTRACTION_FAILED'
}

const NESTED_GZIP = [0x1f, 0x8b] as const
const NESTED_ZSTD = [0x28, 0xb5, 0x2f, 0xfd] as const

function startsWith(data: Uint8Array, magic: readonly number[]): boolean {
  return magic.every((byte, index) => data[index] === byte)
}

async function readTextEntries(tarBytes: Uint8Array, limits: SourceArchiveLimits): Promise<Map<string, string>> {
  const files = new Map<string, string>()
  let count = 0
  let textBytes = 0
  // The archive is already in memory. A body that is not read is skipped when the next entry is read.
  // strict: a truncated or damaged archive throws instead of yielding partial text (EduWork #274).
  for await (const entry of tarEntries(tarBytes, { strict: true })) {
    count += 1
    if (count > limits.maxEntries) throw new LiteratureError(`the downloaded source has more than ${limits.maxEntries} entries`, 'LITERATURE_EXTRACTION_FAILED')
    if (!isSafeArchivePath(entry.path) || (entry.type !== 'File' && entry.type !== 'OldFile' && entry.type !== 'ContiguousFile') || !isTextPath(entry.path)) continue
    const chunks: Uint8Array[] = []
    for await (const chunk of entry.body) {
      textBytes += chunk.byteLength
      if (textBytes > limits.maxTextBytes) throw new LiteratureError(`the text files in the downloaded source exceed ${limits.maxTextBytes} bytes`, 'LITERATURE_EXTRACTION_FAILED')
      // Chunks are views into the input; copying keeps only the text files alive.
      chunks.push(Uint8Array.from(chunk))
    }
    files.set(entry.path, Buffer.concat(chunks).toString('utf8'))
  }
  return files
}

/** Strip LaTeX commands, comments, and environments to readable prose (lossy).
 * @param tex - the LaTeX source
 * @returns the stripped prose
 */
export function stripTex(tex: string): string {
  return tex
    .replace(/(^|[^\\])%.*$/gmu, '$1')
    .replace(/\\begin\{[^}]*\}/gu, '')
    .replace(/\\end\{[^}]*\}/gu, '')
    .replace(/\\[a-zA-Z]+\*?(?:\[[^\]]*\])?\{([^{}]*)\}/gu, '$1')
    .replace(/\\[a-zA-Z]+/gu, ' ')
    .replace(/[{}]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

/** Pick the main `.tex` source (prefer `main.tex`), else the largest `.tex`. */
function mainTex(files: Map<string, string>): string | undefined {
  const candidates = [...files.keys()].filter(path => path.endsWith('.tex'))
  if (candidates.length === 0) return undefined
  const main = candidates.find(path => path.toLowerCase().endsWith('main.tex'))
  if (main !== undefined) return main
  /* v8 ignore next -- candidate paths are always keys of files, so the length fallback is unreachable */
  return candidates.sort((a, b) => (files.get(b)?.length ?? 0) - (files.get(a)?.length ?? 0))[0]
}

/** Bounded extractor options shared across artifact kinds. */
export interface ExtractOptions {
  /** Maximum characters retained per extracted file body. */
  readonly maxFileChars: number
  /** Maximum characters retained in the readable summary. */
  readonly maxSummaryChars: number
}

/** Extract the source into files plus a readable summary.
 * @param gzipBytes - the gzipped tarball or standalone TeX
 * @param options - bounded extractor limits
 * @returns the extracted files and summary
 */
export async function extractSource(gzipBytes: Uint8Array, options: ExtractOptions): Promise<{
  readonly files: LiteratureFulltextFile[]
  readonly summary: string
}> {
  const files = await untarSource(gzipBytes)
  const extracted: LiteratureFulltextFile[] = [...files.entries()].map(([path, content]) => ({
    path,
    kind: kindOf(path),
    content: content.slice(0, options.maxFileChars),
  }))
  // tar can finish without usable entries (e.g. a PDF-only archive). Never turn that into an empty successful
  // fulltext result; the caller then tries HTML and PDF (EduWork #274).
  if (!extracted.some(file => file.content.trim() !== '')) {
    throw new LiteratureError('the downloaded source contains no usable text files', 'LITERATURE_EXTRACTION_FAILED')
  }
  const texPath = mainTex(files)
  /* v8 ignore next -- mainTex returns a path that is always a key of files */
  const summary = texPath !== undefined ? stripTex(files.get(texPath) ?? '').slice(0, options.maxSummaryChars) : ''
  return { files: extracted, summary }
}

/** Extract the text of one pdf.js content item (empty for marked-content items).
 * @param item - one pdf.js content item (`TextItem` or `TextMarkedContent`)
 * @returns the item's text, or empty when it carries none
 */
export function pdfItemText(item: unknown): string {
  const str = (item as { str?: unknown } | null)?.str
  return typeof str === 'string' ? str : ''
}

/** Bounds for PDF text extraction (audit 2026-12-12 L-6): pdf.js runs on the Host's main thread, so a crafted PDF with
 * a huge page count must not hold it indefinitely, and a cancelled job must stop between pages. */
export const PDF_EXTRACT_LIMITS = Object.freeze({ maxPages: 2000 })

/** Options for {@link extractPdfText}. */
export interface PdfExtractOptions {
  /** Stop after this many pages (default {@link PDF_EXTRACT_LIMITS}.maxPages). */
  readonly maxPages?: number
  /** Stop once this many characters have been collected; callers truncate to it anyway. */
  readonly maxChars?: number
  /** Checked before every page. */
  readonly signal?: AbortSignal | undefined
}

/** Extract text from PDF bytes via pdfjs-dist (main-thread, no worker).
 * @param pdfBytes - the PDF bytes
 * @param options - page and character caps, and cancellation
 * @returns the extracted text
 */
export async function extractPdfText(pdfBytes: Uint8Array, options: PdfExtractOptions = {}): Promise<string> {
  const maxPages = options.maxPages ?? PDF_EXTRACT_LIMITS.maxPages
  const maxChars = options.maxChars ?? Number.POSITIVE_INFINITY
  options.signal?.throwIfAborted()
  let task: PDFDocumentLoadingTask
  try {
    const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs')
    task = getDocument({ data: new Uint8Array(pdfBytes), useSystemFonts: true })
  } catch (error: unknown) {
    throw new LiteratureError('the PDF could not be opened', 'LITERATURE_EXTRACTION_FAILED', { cause: error })
  }
  const parts: string[] = []
  try {
    const doc = await task.promise.catch((error: unknown) => {
      throw new LiteratureError('the PDF could not be opened', 'LITERATURE_EXTRACTION_FAILED', { cause: error })
    })
    const pages = Math.min(doc.numPages, maxPages)
    let collected = 0
    try {
      for (let page = 1; page <= pages && collected < maxChars; page++) {
        options.signal?.throwIfAborted()
        const content = await doc.getPage(page).then(pageRef => pageRef.getTextContent())
        const text = content.items.map(pdfItemText).join(' ')
        parts.push(text)
        collected += text.length + 2
      }
    } catch (error: unknown) {
      if (options.signal?.aborted) throw error
      /* v8 ignore next 2 -- a PDF that opens but fails text extraction is not constructible in a fixture */
      throw new LiteratureError('the PDF text could not be extracted', 'LITERATURE_EXTRACTION_FAILED', { cause: error })
    }
  } finally {
    /* v8 ignore next -- task.destroy() rejection is unobservable in-process */
    void task.destroy().catch(() => {})
  }
  return parts.join('\n\n').trim()
}

/** Convert an HTML document to Markdown via turndown.
 * @param html - the HTML document
 * @returns the Markdown
 */
export function htmlToMarkdown(html: string): string {
  return turndown.turndown(html).trim()
}

/**
 * Minify a publisher landing page for PDF-link analysis: drop HTML comments,
 * every `<style>` element and inline `style` attribute, and whitespace-only
 * text nodes, while keeping inline `<script>` bodies and every link-bearing
 * element (`<nav>`/`<footer>`/`<header>`, `<noscript>` fallbacks) verbatim —
 * a PDF link can live in any of them.
 * @param html - the fetched landing-page HTML.
 * @returns the minified HTML.
 */
export function minifyLandingPageHtml(html: string): string {
  // HTML comments cannot contain `--`, so this pre-pass is safe before parsing.
  const doc = parse(html.replace(/<!--[\s\S]*?-->/gu, ''))
  doc.querySelectorAll('style').forEach(element => element.remove())
  doc.querySelectorAll('[style]').forEach(element => element.removeAttribute('style'))
  doc.removeWhitespace()
  return doc.toString()
}
