import { expect, test } from 'bun:test'
import { createCommandExecutor } from '../src/lib/command-executor.js'

test('command executor returns a failed result when a process cannot be spawned', async () => {
  const executor = createCommandExecutor()
  const result = await executor.execute({
    argv: ['/definitely/missing/smart-search-agent-command'],
  })

  expect(result).toEqual(
    expect.objectContaining({
      exitCode: 127,
      stdout: '',
      stderr: expect.any(String),
      durationMs: expect.any(Number),
    })
  )
  expect(result.stderr.length).toBeGreaterThan(0)
})
