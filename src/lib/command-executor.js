export function createCommandExecutor({
  timeoutMs = 45000,
} = {}) {
  async function execute(command) {
    const startedAt = Date.now()
    const child = Bun.spawn(command.argv, {
      stdout: 'pipe',
      stderr: 'pipe',
    })
    let didTimeout = false
    const timer = setTimeout(() => {
      didTimeout = true
      child.kill()
    }, command.timeoutMs ?? timeoutMs)
    const [exitCode, stdout, stderr] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ])

    clearTimeout(timer)

    return {
      durationMs: Date.now() - startedAt,
      exitCode: didTimeout ? 124 : exitCode,
      stdout,
      stderr: didTimeout ? 'Command timed out' : stderr,
    }
  }

  return {
    execute,
  }
}
