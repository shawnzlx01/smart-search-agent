import { afterEach, expect, test } from 'bun:test'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'

const repoRoot = resolve(fileURLToPath(new URL('../', import.meta.url)))
const artifacts = []

afterEach(async () => {
  await Promise.all(
    artifacts.splice(0).map(async ({ child, server, dir }) => {
      if (child && child.exitCode === null) {
        child.kill()
        await child.exited
      }

      if (server) {
        await closeServer(server)
      }

      if (dir) {
        await rm(dir, { recursive: true, force: true })
      }
    })
  )
})

async function closeServer(server) {
  server.stop(true)
}

async function reservePort() {
  const server = Bun.serve({
    fetch() {
      return new Response('ok')
    },
    port: 0,
    hostname: '127.0.0.1',
  })
  const port = server.port

  server.stop(true)
  return port
}

async function createBlockerServer() {
  const server = Bun.serve({
    fetch() {
      return new Response('blocked')
    },
    port: 0,
    hostname: '127.0.0.1',
  })
  const port = server.port

  artifacts.push({ server })
  return port
}

async function spawnApp(port) {
  const dir = await mkdtemp(join(tmpdir(), 'smart-search-agent-'))
  const logPath = join(dir, 'app.log')
  const shell = process.env.SHELL || '/bin/zsh'
  const child = Bun.spawn(
    [
      shell,
      '-lc',
      `exec env HOST=127.0.0.1 NODE_ENV=test PORT=${port} bun run src/index.js > ${JSON.stringify(logPath)} 2>&1`,
    ],
    {
      cwd: repoRoot,
      stdout: 'ignore',
      stderr: 'ignore',
    }
  )

  artifacts.push({ child, dir })
  return { child, logPath }
}

async function readLog(logPath) {
  try {
    return await readFile(logPath, 'utf8')
  } catch (error) {
    if (error.code === 'ENOENT') {
      return ''
    }

    throw error
  }
}

async function waitForLog(logPath, pattern, timeoutMs = 3000) {
  const startedAt = Date.now()

  while (Date.now() - startedAt < timeoutMs) {
    const log = await readLog(logPath)

    if (log.includes(pattern)) {
      return log
    }

    await delay(50)
  }

  throw new Error(`Timed out waiting for ${pattern} in ${logPath}`)
}

test('startup logs server_started on success', async () => {
  const port = await reservePort()
  const { child, logPath } = await spawnApp(port)
  const log = await waitForLog(logPath, '"message":"server_started"')

  expect(log).toContain(`http://127.0.0.1:${port}/`)

  child.kill()
  await child.exited
})

test('startup logs a clear message when the port is already in use', async () => {
  const port = await createBlockerServer()
  const { child, logPath } = await spawnApp(port)

  await child.exited

  const log = await readLog(logPath)

  expect(log).toContain('"message":"server_start_failed"')
  expect(log).toContain(`"port":${port}`)
  expect(log).toContain('"code":"EADDRINUSE"')
  expect(log).toContain('端口已被占用')
})
