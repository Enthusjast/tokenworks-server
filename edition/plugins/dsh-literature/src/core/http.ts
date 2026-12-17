/**
 * The shared, SSRF-guarded HTTP(S) transport for the literature seam. Supports
 * binary bodies (the arXiv source tarball and PDF) and text, enforces url
 * hygiene, same-origin redirect and byte caps, and a cooperative deadline.
 * @module @eduwork/dsh-literature/core/http
 */

import type { LookupAddress, LookupOneOptions, LookupOptions } from 'node:dns'
import { request as httpRequest, type IncomingMessage, type RequestOptions as HttpRequestOptions } from 'node:http'
import { request as httpsRequest, type RequestOptions as HttpsRequestOptions } from 'node:https'
import { isIP, type LookupFunction } from 'node:net'
import { deadline } from '@deepseek-ai/dsh-timeout'
import { LiteratureError } from './error.ts'
import { resolvePublicTarget, type ResolvedAddress } from './private-network.ts'

/** Transport limits a caller (source provider or the service) supplies. */
export interface HttpLimits {
  /** Maximum accepted request URL length. */
  readonly maxUrlLength: number
  /** Maximum response body size in bytes (read is aborted past this). */
  readonly maxResponseBytes: number
  /** Default request timeout in milliseconds. */
  readonly timeoutMs: number
  /** Maximum number of same-origin redirect hops to follow. */
  readonly maxRedirects: number
  /** `User-Agent` header sent on every request. */
  readonly userAgent: string
}

/** One completed HTTP exchange, including binary-or-text body bytes. */
export interface HttpGetResult {
  readonly statusCode: number
  readonly body: Uint8Array
  readonly contentType: string | null
  readonly finalUrl: string
}

/** Per-call transport options. */
export interface HttpGetOptions {
  /** Allow cross-origin redirects (used only for the `doi.org` resolver hop). */
  readonly followCrossOrigin?: boolean
}

/** Validate a request URL against basic transport hygiene. */
function validateUrl(input: string, maxUrlLength: number): URL {
  if (input.length > maxUrlLength) {
    throw new LiteratureError(`URL exceeds the maximum length of ${maxUrlLength}`, 'LITERATURE_FETCH_FAILED')
  }
  let url: URL
  try {
    url = new URL(input)
  } catch (error: unknown) {
    throw new LiteratureError(`invalid URL: ${input}`, 'LITERATURE_FETCH_FAILED', { cause: error })
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new LiteratureError(`unsupported URL scheme "${url.protocol}"`, 'LITERATURE_FETCH_FAILED')
  }
  if (url.username.length > 0 || url.password.length > 0) {
    throw new LiteratureError('credentials in URLs are not allowed', 'LITERATURE_FETCH_FAILED')
  }
  return url
}

function isRedirectStatus(status: number): boolean {
  return status === 301 || status === 302 || status === 303 || status === 307 || status === 308
}

/**
 * Fetch one URL, following only same-origin redirects up to the hop cap, and
 * return the bounded body bytes.
 * @param input - the URL to fetch.
 * @param limits - transport limits.
 * @param signal - optional caller abort signal.
 * @param options - per-call options.
 * @returns the exchange with body bytes.
 */
export interface TransportResponse {
  readonly status: number
  readonly headers: Headers
  readonly body: ReadableStream<Uint8Array> | null
}

/** Request shape handed to a test transport (the same fields the pinned request sends). */
export interface HttpTransportInit {
  readonly method: 'GET'
  readonly redirect: 'manual'
  readonly headers: Record<string, string>
  readonly signal: AbortSignal
}

/** A replacement transport; only unit tests install one. */
export type HttpTransport = (url: string, init: HttpTransportInit) => Promise<TransportResponse>

// Production always connects to the address resolvePublicTarget checked (pinnedRequest). The earlier
// "globalThis.fetch was replaced, so use it" switch let any host component that wraps fetch silently turn
// the DNS pinning off (TokenWorks audit 2026-12-12 S-2); tests now install their transport explicitly.
let testTransport: HttpTransport | undefined

/**
 * Install (or with `undefined`, remove) the transport unit tests use instead of the pinned request.
 * Nothing in the plugin calls this; the address check before each hop still runs.
 */
export function setHttpTransportForTests(transport: HttpTransport | undefined): void {
  testTransport = transport
}

function pinnedRequest(
  href: string,
  addresses: readonly ResolvedAddress[],
  limits: HttpLimits,
  signal: AbortSignal,
): Promise<TransportResponse> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new Error('aborted'))
      return
    }
    const url = new URL(href)
    const isHttps = url.protocol === 'https:'
    const host = url.hostname.replace(/^\[|\]$/g, '')
    const pinnedLookup: LookupFunction = (
      _hostname: string,
      options: LookupOptions | LookupOneOptions,
      callback: (err: NodeJS.ErrnoException | null, address: string | LookupAddress[], family?: number) => void,
    ): void => {
      const wantsAll = options.all === true
      const requestedFamily = typeof options.family === 'number' ? options.family : 0
      const candidates = requestedFamily === 4 || requestedFamily === 6
        ? addresses.filter(row => row.family === requestedFamily)
        : addresses
      const usable = candidates.length > 0 ? candidates : addresses
      if (wantsAll) {
        callback(null, usable.map(row => ({ address: row.address, family: row.family })))
        return
      }
      const first = usable[0]!
      callback(null, first.address, first.family)
    }

    const baseOptions: HttpRequestOptions = {
      method: 'GET',
      agent: false,
      headers: {
        'user-agent': limits.userAgent,
        accept: '*/*',
      },
      lookup: pinnedLookup,
    }

    let settled = false
    const onAbort = (): void => {
      req.destroy(new Error('aborted'))
    }
    const cleanupAbort = (): void => {
      signal.removeEventListener('abort', onAbort)
    }

    const onResponse = (res: IncomingMessage): void => {
      if (settled) {
        res.destroy()
        return
      }
      settled = true
      const headers = new Headers()
      for (const [key, value] of Object.entries(res.headers)) {
        if (typeof value === 'string') headers.append(key, value)
        else if (Array.isArray(value)) {
          for (const item of value) headers.append(key, item)
        }
      }
      let closed = false
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          const finish = (err?: unknown): void => {
            if (closed) return
            closed = true
            cleanupAbort()
            if (err !== undefined) controller.error(err)
            else controller.close()
          }
          res.on('data', (chunk: Buffer | Uint8Array) => {
            if (closed) return
            controller.enqueue(chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk))
            if ((controller.desiredSize ?? 1) <= 0) res.pause()
          })
          res.on('end', () => finish())
          res.on('error', err => finish(err))
          res.on('close', () => {
            if (!closed && !res.complete) finish(new Error('response stream closed prematurely'))
          })
        },
        pull() {
          if (!closed) res.resume()
        },
        cancel() {
          closed = true
          cleanupAbort()
          res.destroy()
          req.destroy()
        },
      })
      resolve({ status: res.statusCode ?? 0, headers, body })
    }

    let req: ReturnType<typeof httpRequest>
    if (isHttps) {
      const httpsOptions: HttpsRequestOptions = isIP(host) === 0
        ? { ...baseOptions, servername: host }
        : baseOptions
      req = httpsRequest(url, httpsOptions, onResponse)
    } else {
      req = httpRequest(url, baseOptions, onResponse)
    }

    req.on('error', (error) => {
      cleanupAbort()
      if (!settled) {
        settled = true
        reject(error)
      }
    })
    signal.addEventListener('abort', onAbort, { once: true })
    req.end()
  })
}

export async function httpGet(input: string, limits: HttpLimits, signal?: AbortSignal, options?: HttpGetOptions): Promise<HttpGetResult> {
  if (signal?.aborted) throw new LiteratureError('literature request aborted', 'LITERATURE_FETCH_FAILED')

  using d = deadline(signal, limits.timeoutMs, 'LITERATURE_FETCH_FAILED')
  let currentUrl = validateUrl(input, limits.maxUrlLength).href
  let currentOrigin = new URL(currentUrl).origin
  let redirects = 0
  let crossOriginHops = 0

  for (;;) {
    const resolved = await resolvePublicTarget(currentUrl)
    if (!resolved.ok) throw new LiteratureError(resolved.error, 'LITERATURE_FETCH_FAILED')
    let response: TransportResponse
    try {
      d.signal.throwIfAborted()
      response = testTransport !== undefined
        ? await testTransport(currentUrl, {
          method: 'GET',
          redirect: 'manual',
          headers: { 'user-agent': limits.userAgent, accept: '*/*' },
          signal: d.signal,
        })
        : await pinnedRequest(currentUrl, resolved.addresses, limits, d.signal)
    } catch (error: unknown) {
      if (signal?.aborted) throw new LiteratureError('literature request aborted', 'LITERATURE_FETCH_FAILED', { cause: error })
      if (d.signal.aborted) throw new LiteratureError('literature request timed out', 'LITERATURE_FETCH_FAILED', { cause: error })
      throw new LiteratureError(`request failed: ${currentUrl}`, 'LITERATURE_FETCH_FAILED', { cause: error })
    }

    if (isRedirectStatus(response.status)) {
      await response.body?.cancel().catch(() => {})
      const location = response.headers.get('location')
      if (location === null) throw new LiteratureError(`redirect without location: ${currentUrl}`, 'LITERATURE_FETCH_FAILED')
      let resolvedLocation: string
      try {
        resolvedLocation = new URL(location, currentUrl).href
      } catch (error: unknown) {
        throw new LiteratureError(`invalid redirect URL: ${location}`, 'LITERATURE_FETCH_FAILED', { cause: error })
      }
      const next = validateUrl(resolvedLocation, limits.maxUrlLength)
      if (next.origin !== currentOrigin) {
        // One cross-origin hop (the DOI resolver) is allowed on request; a
        // second one would let a publisher chain redirect anywhere.
        if (options?.followCrossOrigin !== true || crossOriginHops >= 1) {
          throw new LiteratureError(`cross-origin redirect blocked: ${next.href}`, 'LITERATURE_FETCH_FAILED')
        }
        crossOriginHops += 1
        currentOrigin = next.origin
      }
      if (redirects >= limits.maxRedirects) throw new LiteratureError('exceeded the redirect budget', 'LITERATURE_FETCH_FAILED')
      redirects += 1
      currentUrl = next.href
      continue
    }

    const lengthHeader = response.headers.get('content-length')
    if (lengthHeader !== null) {
      const declared = Number(lengthHeader)
      if (Number.isFinite(declared) && declared > limits.maxResponseBytes) {
        await response.body?.cancel().catch(() => {})
        throw new LiteratureError(`response exceeds the byte cap of ${limits.maxResponseBytes}`, 'LITERATURE_FETCH_FAILED')
      }
    }

    let bytes: Uint8Array
    try {
      bytes = new Uint8Array(await readBounded(response, limits.maxResponseBytes, d.signal, signal))
    } catch (error: unknown) {
      if (error instanceof LiteratureError) throw error
      if (signal?.aborted) throw new LiteratureError('literature request aborted', 'LITERATURE_FETCH_FAILED', { cause: error })
      if (d.signal.aborted) throw new LiteratureError('literature request timed out', 'LITERATURE_FETCH_FAILED', { cause: error })
      throw new LiteratureError(`request failed: ${currentUrl}`, 'LITERATURE_FETCH_FAILED', { cause: error })
    }
    return {
      statusCode: response.status,
      body: bytes,
      contentType: response.headers.get('content-type'),
      finalUrl: currentUrl,
    }
  }
}

/** Read the body up to the byte cap, aborting past it. */
async function readBounded(response: TransportResponse, maxBytes: number, signal: AbortSignal, upstream?: AbortSignal): Promise<Uint8Array> {
  if (response.body === null) return new Uint8Array(0)
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    for (;;) {
      if (signal.aborted) {
        await reader.cancel().catch(() => {})
        throw new LiteratureError(upstream?.aborted === true ? 'literature request aborted' : 'literature request timed out', 'LITERATURE_FETCH_FAILED')
      }
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > maxBytes) {
        await reader.cancel().catch(() => {})
        throw new LiteratureError(`response exceeds the byte cap of ${maxBytes}`, 'LITERATURE_FETCH_FAILED')
      }
      chunks.push(value)
      if (signal.aborted) {
        await reader.cancel().catch(() => {})
        throw new LiteratureError(upstream?.aborted === true ? 'literature request aborted' : 'literature request timed out', 'LITERATURE_FETCH_FAILED')
      }
    }
  } finally {
    reader.releaseLock()
  }
  const out = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    out.set(chunk, offset)
    offset += chunk.byteLength
  }
  return out
}
