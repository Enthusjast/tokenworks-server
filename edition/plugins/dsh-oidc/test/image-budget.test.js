import assert from 'node:assert/strict'
import test from 'node:test'
import { resolveEnterpriseProfiles } from '../src/host/provider/core.js'

// DSH 0.3 pi-ai: maxImageBytes = min(floor(maxRequestImageBytes / requestImageBudgetCount / 4) * 3, per-image cap).
// The route must carry requestImageBudgetCount, or the cap becomes NaN and every image request fails.
function piImageCap(route) {
  const allocated = Math.floor(route.maxRequestImageBytes / route.requestImageBudgetCount / 4) * 3
  return Math.min(allocated, route.requestImageMaxBytes)
}

const campus = extra => ({ providers: { campus: {
  displayName: 'Campus AI', apiKeyEnv: 'CAMPUS_API_KEY', baseURL: 'https://ai.example.edu/v1',
  models: [{ id: 'campus-max', input: ['text', 'image'] }], ...extra,
} } })

test('school routes carry the DSH 0.3 image budgets and yield a positive per-image cap', () => {
  const [route] = resolveEnterpriseProfiles(campus())
  assert.equal(route.requestImageBudgetCount, 20)
  assert.equal(route.maxRequestImages, 50)
  assert.equal(route.imageOffloadCountQuantum, 10)
  const cap = piImageCap(route)
  assert.ok(Number.isSafeInteger(cap) && cap > 0, `per-image cap ${cap}`)
  assert.equal(cap, Math.min(Math.floor(20 * 1024 * 1024 / 20 / 4) * 3, 1024 * 1024))
})

test('school routes accept configured image budgets and refuse impossible ones', () => {
  const [route] = resolveEnterpriseProfiles(campus({ requestImageBudgetCount: 4, maxRequestImages: 8 }))
  assert.equal(route.requestImageBudgetCount, 4)
  assert.equal(route.imageOffloadCountQuantum, 8)
  assert.throws(() => resolveEnterpriseProfiles(campus({ maxRequestImages: 5, imageOffloadCountQuantum: 6 })), /imageOffloadCountQuantum/)
  assert.throws(() => resolveEnterpriseProfiles(campus({ maxRequestImageBytes: 8, requestImageBudgetCount: 4 })), /four base64 bytes/)
  assert.throws(() => resolveEnterpriseProfiles(campus({ requestImageBudgetCount: 0 })), /requestImageBudgetCount/)
})
