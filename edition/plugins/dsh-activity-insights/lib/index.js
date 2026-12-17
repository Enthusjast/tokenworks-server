import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { z } from 'zod'
import { Service } from '@deepseek-ai/cordis'
import { runtimeProjection } from './runtime-projection.js'
import { aggregateActivitySummaries, canonicalTimeZone, summarizeActivitySnapshot } from './core.js'
import { ActivitySummaryStore } from './summary-store.js'
import { emptyProfile, readActivityProfile } from './profile.js'

export const name = 'activity-insights-native'
const remoteInitializers = []

function parseRequest(value) {
  let parsed
  try { parsed = JSON.parse(value || '{}') } catch { throw new Error('activity request must be valid JSON') }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('activity request must be an object')
  return {
    timeZone: canonicalTimeZone(typeof parsed.timeZone === 'string' ? parsed.timeZone : undefined),
    refresh: parsed.refresh === true,
  }
}

async function mapConcurrent(values, concurrency, project) {
  const result = new Array(values.length)
  let cursor = 0
  const workers = Array.from({ length: Math.min(concurrency, values.length) }, async () => {
    while (cursor < values.length) {
      const index = cursor++
      try { result[index] = { status: 'fulfilled', value: await project(values[index]) } }
      catch (reason) { result[index] = { status: 'rejected', reason } }
    }
  })
  await Promise.all(workers)
  return result
}

function idleProgress() {
  return {
    state: 'idle',
    phase: 'listing',
    completed: 0,
    total: 0,
    reusedSessions: 0,
    updatedSessions: 0,
    skippedSessions: 0,
  }
}

async function within(operation, timeoutMs, fallback) {
  let timeout
  try {
    return await Promise.race([
      operation,
      new Promise(resolve => { timeout = setTimeout(() => resolve(fallback), timeoutMs) }),
    ])
  } finally {
    clearTimeout(timeout)
  }
}

export class ActivityInsightsService extends TypertRemoteService {
  static inject = ['sessionQuery', 'profileContext', 'sessionProjections']

  constructor(ctx, config = {}) {
    super(ctx, 'activityInsights')
    for (const initialize of remoteInitializers) initialize.call(this)
    config = z.object({
      cacheMs: z.number().int().min(10000).max(600000).default(60000),
      concurrency: z.number().int().min(1).max(4).default(2),
      requestTimeoutMs: z.number().int().min(5000).max(120000).default(30000),
      profileTimeoutMs: z.number().int().min(500).max(10000).default(3000),
      cacheNamespace: z.string().regex(/^[a-z0-9][a-z0-9._-]{0,63}$/).default('default'),
    }).strict().parse(config)
    this.ctx = ctx
    this.query = ctx.sessionQuery
    this.cacheMs = config.cacheMs
    this.concurrency = config.concurrency
    this.requestTimeoutMs = config.requestTimeoutMs
    this.profileTimeoutMs = config.profileTimeoutMs
    this.lifetime = new AbortController()
    this.cache = new Map()
    this.memoryEntries = undefined
    this.memoryTimeZone = undefined
    this.activeScan = undefined
    this.scanProgress = idleProgress()
    this.store = new ActivitySummaryStore({
      dshHome: ctx.profileContext.home,
      namespace: config.cacheNamespace,
      logger: ctx.logger,
    })
    ctx.effect(() => async () => {
      this.lifetime.abort()
      await Promise.allSettled(this.activeScan ? [this.activeScan.promise] : [])
    })
  }

  async [Service.init]() {
    await this.ctx.sessionProjections.register(runtimeProjection)
  }

  async profile() { return readActivityProfile(this.ctx) }

  setProgress(patch) {
    this.scanProgress = { ...this.scanProgress, ...patch }
  }

  async readLive(record, previous, timeZone, signal) {
    let observation
    try {
      observation = await this.query.observeSession(record.header.id, { signal, projectionMode: 'all' })
      if (previous && previous.cursor === observation.cursor) return { entry: previous, reused: true, stable: false }
      const canAppend = previous && observation.cursor > previous.cursor
      const events = canAppend
        ? observation.events.filter(event => Number.isSafeInteger(event?.seq) && event.seq > previous.cursor)
        : observation.events
      const summary = summarizeActivitySnapshot(
        { header: { ...observation.header, seedLength: observation.inheritedEventCount }, events },
        { timeZone, projections: { values: { sessionStats: observation.projections.values.tokenworksActivityRuntime } }, ...(canAppend ? { previous: previous.summary, tail: true } : {}) },
      )
      return {
        entry: {
          sessionId: String(observation.header.id),
          revision: previous?.revision ?? '',
          cursor: observation.cursor,
          summary,
        },
        reused: false,
        stable: false,
      }
    } finally {
      observation?.[Symbol.dispose]()
    }
  }

  async readPersisted(record, revision, previous, timeZone, signal) {
    if (previous?.revision === revision) return { entry: previous, reused: true, stable: true }
    return this.readObserved(record, previous, timeZone, signal, revision)
  }

  async readObserved(record, previous, timeZone, signal, knownRevision = '') {
    let observation
    try {
      observation = await this.query.observeSession(record.header.id, { signal, projectionMode: 'all' })
      const revision = observation.revision === undefined ? knownRevision : String(observation.revision)
      if (previous && revision && previous.revision === revision) return { entry: previous, reused: true, stable: true }
      const canAppend = previous && observation.cursor > previous.cursor
      const events = canAppend
        ? observation.events.filter(event => Number.isSafeInteger(event?.seq) && event.seq > previous.cursor)
        : observation.events
      return {
        entry: {
          sessionId: String(observation.header.id),
          revision,
          cursor: observation.cursor,
          summary: summarizeActivitySnapshot(
            { header: { ...observation.header, seedLength: observation.inheritedEventCount }, events },
            { timeZone, projections: { values: { sessionStats: observation.projections.values.tokenworksActivityRuntime } }, ...(canAppend ? { previous: previous.summary, tail: true } : {}) },
          ),
        },
        reused: false,
        stable: Boolean(revision),
      }
    } finally {
      observation?.[Symbol.dispose]()
    }
  }

  async calculate(options, requestSignal) {
    const startedAt = Date.now()
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(new Error('activity insights request timed out')), this.requestTimeoutMs)
    const signal = AbortSignal.any([controller.signal, this.lifetime.signal, ...(requestSignal ? [requestSignal] : [])])
    this.scanProgress = { ...idleProgress(), state: 'running', phase: 'listing' }
    try {
      signal.throwIfAborted()
      const records = await this.query.listSessions(signal)
      const persistence = this.ctx.get('sessionPersistence')
      let snapshots = []
      if (persistence) {
        snapshots = await persistence.list({ signal })
      }
      const revisions = new Map(snapshots.map(snapshot => [String(snapshot.header.id), String(snapshot.revision)]))
      const stableEntries = await this.store.load(options.timeZone)
      const priorMemory = this.memoryTimeZone === options.timeZone ? this.memoryEntries : undefined
      const activeIDs = new Set(records.map(record => String(record.header.id)))
      let cacheDirty = false
      for (const sessionID of stableEntries.keys()) {
        if (!activeIDs.has(sessionID)) {
          stableEntries.delete(sessionID)
          cacheDirty = true
        }
      }

      this.setProgress({ phase: 'scanning', total: records.length })
      const reads = await mapConcurrent(records, this.concurrency, async record => {
        signal.throwIfAborted()
        const sessionID = String(record.header.id)
        const stablePrevious = stableEntries.get(sessionID)
        const memoryPrevious = priorMemory?.get(sessionID)
        try {
          let result
          if (record.live) {
            result = await this.readLive(record, memoryPrevious ?? stablePrevious, options.timeZone, signal)
          } else {
            const revision = revisions.get(sessionID)
            result = revision
              ? await this.readPersisted(record, revision, stablePrevious, options.timeZone, signal)
              : await this.readObserved(record, stablePrevious, options.timeZone, signal)
          }
          if (result.reused) this.setProgress({ reusedSessions: this.scanProgress.reusedSessions + 1 })
          else this.setProgress({ updatedSessions: this.scanProgress.updatedSessions + 1 })
          return result
        } catch (error) {
          signal.throwIfAborted()
          this.setProgress({ skippedSessions: this.scanProgress.skippedSessions + 1 })
          return { entry: memoryPrevious ?? stablePrevious, reused: true, stable: false, error }
        } finally {
          this.setProgress({ completed: this.scanProgress.completed + 1 })
        }
      })
      signal.throwIfAborted()

      const memoryEntries = new Map()
      for (const read of reads) {
        const result = read.status === 'fulfilled' ? read.value : undefined
        if (!result?.entry) continue
        memoryEntries.set(result.entry.sessionId, result.entry)
        if (result.stable && result.entry.revision) {
          if (!result.reused) cacheDirty = true
          stableEntries.set(result.entry.sessionId, result.entry)
        }
      }
      const profile = await within(this.profile(), this.profileTimeoutMs, emptyProfile())
      signal.throwIfAborted()
      if (cacheDirty) {
        this.setProgress({ phase: 'saving' })
        await this.store.save(options.timeZone, stableEntries, {
          total: this.scanProgress.total,
          reusedSessions: this.scanProgress.reusedSessions,
          updatedSessions: this.scanProgress.updatedSessions,
          skippedSessions: this.scanProgress.skippedSessions,
          durationMs: Date.now() - startedAt,
        })
      }
      const value = {
        ...aggregateActivitySummaries([...memoryEntries.values()].map(entry => entry.summary), {
          timeZone: options.timeZone,
          days: 365,
        }),
        profile,
        skippedSessions: this.scanProgress.skippedSessions,
      }
      signal.throwIfAborted()
      this.memoryEntries = memoryEntries
      this.memoryTimeZone = options.timeZone
      this.cache.set(options.timeZone, { at: Date.now(), value })
      this.setProgress({ state: 'ready', phase: 'ready' })
      return value
    } catch (error) {
      this.setProgress({ state: 'error', phase: 'ready' })
      throw error
    } finally {
      clearTimeout(timeout)
    }
  }

  async snapshot(request, signal) {
    this.lifetime.signal.throwIfAborted()
    signal?.throwIfAborted()
    const options = parseRequest(request)
    const cached = this.cache.get(options.timeZone)
    if (!options.refresh && cached && Date.now() - cached.at < this.cacheMs) return { ...cached.value, profile: await within(this.profile(), this.profileTimeoutMs, emptyProfile()) }

    while (this.activeScan) {
      const scan = this.activeScan
      if (scan.timeZone === options.timeZone && !scan.controller.signal.aborted) return this.joinScan(scan, signal)
      try { await this.joinScan(scan, signal) } catch (error) { /* This caller starts its own scan after the prior scan failed. */ }
      this.lifetime.signal.throwIfAborted()
      signal?.throwIfAborted()
    }
    const controller = new AbortController()
    const promise = this.calculate(options, controller.signal)
    const scan = { timeZone: options.timeZone, promise, controller, waiters: 0 }
    this.activeScan = scan
    const release = () => { if (this.activeScan === scan) this.activeScan = undefined }
    promise.then(release, release)
    return this.joinScan(scan, signal)
  }

  async joinScan(scan, signal) {
    signal?.throwIfAborted()
    scan.waiters++
    let abort
    try {
      return signal ? await Promise.race([scan.promise, new Promise((_, reject) => {
        abort = () => reject(signal.reason)
        signal.addEventListener('abort', abort, { once: true })
      })]) : await scan.promise
    } finally {
      if (abort) signal.removeEventListener('abort', abort)
      scan.waiters--
      if (scan.waiters === 0) scan.controller.abort()
    }
  }

  async progress(signal) {
    signal?.throwIfAborted()
    return { ...this.scanProgress }
  }
}

for (const method of ['snapshot', 'progress']) {
  Remote(method)(ActivityInsightsService.prototype[method], {
    kind: 'method', name: method, static: false, private: false,
    addInitializer(initializer) { remoteInitializers.push(initializer) },
  })
}

export default ActivityInsightsService
