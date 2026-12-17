import { ToolExecutionPipeline } from '@deepseek-ai/dsh-tools/pipeline'

// Unit-only approved/denied outcomes. The shipped runtime probe exercises real policy.
export function mockPipeline(t, execute) {
  t.mock.method(ToolExecutionPipeline.prototype, 'prepare', async input => ({ kind: 'dispatch', exec: input }))
  t.mock.method(ToolExecutionPipeline.prototype, 'dispatch', async exec => ({ kind: 'final-result', result: await execute(exec) }))
  t.mock.method(ToolExecutionPipeline.prototype, 'complete', async (_exec, outcome) => outcome.result)
}
