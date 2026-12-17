import {createHash, randomUUID} from 'node:crypto'
import {isDeepStrictEqual} from 'node:util'
import {sessionReferences} from './import-relations.js'

const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const prefix = (a, b) => a.length <= b.length && a.every((row, i) => isDeepStrictEqual(row, b[i]))

// Plan one source home's identities before writing it. A conflict can require
// copying an otherwise identical parent/child too; never alter the target tree.
export async function planSessionImports(records, persistence, openStore, ledger) {
  const plans = new Map(), reserved = new Set(records.map(record => record.header.id))
  const allocate = async fingerprint => {
    let id = `session-import-${fingerprint.slice(0, 32)}`
    if (reserved.has(id) || await persistence.stat(id)) id += `-${randomUUID()}`
    reserved.add(id)
    return id
  }
  for (const record of records) {
    const store = await openStore(record.staged)
    let handle
    try {
      handle = await store.persistence.open(record.header.id, 'read')
      const {events} = await handle.read(), header = handle.header
      if (plans.has(header.id)) throw Error(`来源存在重复会话标识：${header.id}`)
      const fingerprint = digest({header, events, inheritedEventCount:handle.inheritedEventCount})
      const key = `${header.id}:${fingerprint}`
      const receipt = ledger[key], receiptExists = receipt && await persistence.stat(receipt)
      let id = receiptExists ? receipt : header.id, skip = false, existingReferences
      if (receiptExists || await persistence.stat(id)) {
        const current = await persistence.open(id, 'read')
        try {
          const existing = (await current.read()).events
          const identity = value => { const {id, cwd, parentSession, ...rest} = value; return rest }
          skip = current.inheritedEventCount === handle.inheritedEventCount && (receiptExists
            ? isDeepStrictEqual(identity(header), identity(current.header)) && existing.length >= events.length
            : isDeepStrictEqual(header, current.header) && prefix(events, existing))
          if (skip) existingReferences = sessionReferences(current.header, existing.slice(0, events.length))
        } finally { await current.close() }
        if (!skip) id = await allocate(fingerprint)
      }
      plans.set(header.id, {id, key, fingerprint, skip, references:sessionReferences(header, events), existingReferences})
    } finally { await handle?.close(); await store.close() }
  }
  // Each pass only changes a reused node into a new copy, so this terminates
  // after at most one change per node even for cyclic Team relationships.
  let changed
  do {
    changed = false
    for (const plan of plans.values()) {
      if (!plan.skip) continue
      const expected = plan.references.map(id => plans.get(id)?.id ?? id)
      if (isDeepStrictEqual(expected, plan.existingReferences)) continue
      plan.id = await allocate(plan.fingerprint); plan.skip = false; changed = true
    }
  } while (changed)
  return plans
}
