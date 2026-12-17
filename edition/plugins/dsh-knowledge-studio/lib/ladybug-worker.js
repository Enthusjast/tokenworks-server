import { isAbsolute } from 'node:path'
import { Database, Connection } from './ladybug.js'

const path = process.argv[2]
if (!process.send || !path || !isAbsolute(path)) throw new Error('Knowledge database worker requires IPC and an absolute database path')
const database = new Database(path)
const connection = new Connection(database)
let closed = false
let tail = Promise.resolve()

async function close() {
  if (closed) return
  closed = true
  await connection.close()
  await database.close()
}

async function query(statement, params) {
  let result
  if (params !== undefined) {
    const prepared = await connection.prepare(statement)
    if (!prepared.isSuccess()) throw new Error(prepared.getErrorMessage())
    result = await connection.execute(prepared, params)
  } else result = await connection.query(statement)
  if (Array.isArray(result)) throw new Error('Expected one Ladybug query result')
  try { return await result.getAll() }
  finally { result.close() }
}

process.on('message', message => {
  tail = tail.then(async () => {
    try {
      if (!Number.isSafeInteger(message?.id) || !['query', 'close'].includes(message.operation)
        || (message.operation === 'query' && (typeof message.statement !== 'string'
          || (message.params !== undefined && (message.params === null || typeof message.params !== 'object' || Array.isArray(message.params)))))) {
        throw new Error('Invalid knowledge database request')
      }
      if (closed) throw new Error('Knowledge database is closed')
      const rows = message.operation === 'close' ? await close() : await query(message.statement, message.params)
      process.send({ id: message.id, type: 'result', rows })
    } catch (error) {
      // Validation must never reject the queue itself: one malformed message used to
      // poison the tail and silently hang every later request. Replying with an
      // unmatchable id would make the parent treat the worker as broken and kill it,
      // so such requests are logged and skipped instead.
      if (Number.isSafeInteger(message?.id)) process.send({ id: message.id, type: 'error', message: error.message })
      else console.error(`Ignored an invalid knowledge database request: ${error.message}`)
    }
  })
})
process.once('disconnect', () => { void tail.finally(close) })
process.send({ ready: true })
