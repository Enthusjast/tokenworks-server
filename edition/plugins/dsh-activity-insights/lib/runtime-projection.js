// Runtime fold adapted from DeepSeek session-stats/projection.ts (MIT; NOTICE).
import { z } from 'zod'

const totals = z.object({ llmMs: z.number().nonnegative(), toolMs: z.number().nonnegative() }).strict()
const stateSchema = totals.extend({
  inheritedEventCount: z.number().int().nonnegative(),
  openStep: z.object({ turn: z.number().int(), step: z.number().int(), startTime: z.number() }).nullable(),
  pendingCalls: z.record(z.string(), z.number()),
})

/** Official runtime semantics over this branch's own events; no inherited timers survive the cut. */
export const runtimeProjection = {
  key: 'tokenworksActivityRuntime', stateVersion: 1, stateSchema,
  init: (_header, inheritedEventCount) => ({ inheritedEventCount, llmMs: 0, toolMs: 0, openStep: null, pendingCalls: {} }),
  apply(state, event) {
    if (event.seq < state.inheritedEventCount) return state
    switch (event.type) {
      case 'step/start':
        return { ...state, openStep: { turn: event.data.turn, step: event.data.step, startTime: event.time } }
      case 'assistant/message': {
        const open = state.openStep
        if (open === null || open.turn !== event.data.turn || open.step !== event.data.step) return state
        return { ...state, llmMs: state.llmMs + Math.max(0, event.time - open.startTime), openStep: null }
      }
      case 'tool/call':
        return { ...state, pendingCalls: { ...state.pendingCalls, [event.data.callId]: event.time } }
      case 'tool/result': {
        const callId = event.data.message.source.callId
        const dispatched = Object.hasOwn(state.pendingCalls, callId) ? state.pendingCalls[callId] : undefined
        if (dispatched === undefined) return state
        const pendingCalls = Object.fromEntries(Object.entries(state.pendingCalls).filter(([id]) => id !== callId))
        return { ...state, toolMs: state.toolMs + Math.max(0, event.time - dispatched), pendingCalls }
      }
      case 'step/end':
        return state.openStep === null ? state : { ...state, openStep: null }
      case 'turn/end':
        return Object.keys(state.pendingCalls).length === 0 ? state : { ...state, pendingCalls: {} }
      default:
        return state
    }
  },
  wire: {
    viewSchema: totals, summary: false,
    view: state => ({ llmMs: state.llmMs, toolMs: state.toolMs }),
  },
}
