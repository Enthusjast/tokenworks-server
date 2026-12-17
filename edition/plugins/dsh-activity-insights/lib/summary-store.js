import { readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import { z } from 'zod'

const CACHE_SCHEMA_VERSION = 5
const MAX_CACHE_BYTES = 64 * 1024 * 1024

const count = z.number().int().nonnegative()
const name = z.string().max(256)
const ranked = z.array(z.object({ name, count }).strict())
// Durable input is allowlisted before it can be reused or written back. No
// message content, arbitrary cache fields, account identity or paths survive.
const entrySchema = z.object({
  sessionId: name.min(1), revision: z.string().min(1).max(1024), cursor: z.number().int().min(-1),
  summary: z.object({
    schemaVersion: z.literal(3), sessionId: name.min(1), subagent: z.boolean(),
    firstHumanTime: z.number().finite().nullable(), lastTime: z.number().finite().nullable(),
    currentReasoning: name, userMessages: count, assistantMessages: count, toolCalls: count,
    skillInvocations: count, usageCalls: count, recordedTokens: count, peakTokens: count, runtimeMs: count,
    days: z.array(z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), active: z.boolean(),
      turns: count, assistantMessages: count, toolCalls: count, tokens: count }).strict()),
    tools: ranked, skills: ranked, models: ranked, reasoning: ranked,
  }).strict(),
}).strict().refine(value => value.sessionId === value.summary.sessionId)

function record(timeZone, entries, scan) {
  return {
    schemaVersion: CACHE_SCHEMA_VERSION,
    timeZone,
    savedAt: new Date().toISOString(),
    scan: {
      total: Number.isSafeInteger(scan?.total) ? scan.total : entries.size,
      reusedSessions: Number.isSafeInteger(scan?.reusedSessions) ? scan.reusedSessions : 0,
      updatedSessions: Number.isSafeInteger(scan?.updatedSessions) ? scan.updatedSessions : 0,
      skippedSessions: Number.isSafeInteger(scan?.skippedSessions) ? scan.skippedSessions : 0,
      durationMs: Number.isSafeInteger(scan?.durationMs) ? scan.durationMs : 0,
    },
    sessions: [...entries.values()].map(entry => ({
      sessionId: entry.sessionId,
      revision: entry.revision,
      cursor: entry.cursor,
      summary: entry.summary,
    })),
  }
}

/** Best-effort local persistence for content-free per-session projections. */
export class ActivitySummaryStore {
  constructor(options) {
    this.filename = join(
      options.dshHome,
      'derived',
      'activity-insights',
      'v5',
      `${options.namespace}.json`,
    )
    this.logger = options.logger
  }

  warn(message) {
    this.logger?.warn(`activity-insights-native: ${message}`)
  }

  async load(timeZone) {
    try {
      const info = await stat(this.filename)
      if (!info.isFile() || info.size > MAX_CACHE_BYTES) {
        this.warn('ignored an oversized or non-file activity summary cache')
        return new Map()
      }
      const parsed = JSON.parse(await readFile(this.filename, 'utf8'))
      if (parsed?.schemaVersion !== CACHE_SCHEMA_VERSION || parsed?.timeZone !== timeZone || !Array.isArray(parsed?.sessions)) {
        return new Map()
      }
      const entries = new Map()
      for (const entry of parsed.sessions) {
        const result = entrySchema.safeParse(entry)
        if (result.success) entries.set(result.data.sessionId, result.data)
      }
      return entries
    } catch (error) {
      if (error?.code !== 'ENOENT') this.warn('could not read the activity summary cache', error)
      return new Map()
    }
  }

  async save(timeZone, entries, scan) {
    try {
      await writeFileAtomic(this.filename, `${JSON.stringify(record(timeZone, entries, scan))}\n`, {
        mode: 0o600,
        dirMode: 0o700,
      })
    } catch (error) {
      this.warn('could not persist the activity summary cache', error)
    }
  }
}
