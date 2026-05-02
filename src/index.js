import { websocket } from 'hono/bun'
import { createApp } from './app.js'
import { loadEnv } from './lib/env.js'

function logServerStarted(env, server) {
  console.log(
    JSON.stringify({
      level: 'info',
      message: 'server_started',
      url: `http://${env.host}:${server.port}/`,
      bind: server.url.toString(),
      nodeEnv: env.nodeEnv,
    })
  )
}

function logServerStartFailed(env, error) {
  const errorCode = error?.code ?? 'UNKNOWN'
  const message = errorCode === 'EADDRINUSE' ? '端口已被占用' : error?.message ?? '服务器启动失败'

  console.error(
    JSON.stringify({
      level: 'error',
      message: 'server_start_failed',
      code: errorCode,
      port: env.port,
      host: env.host,
      detail: message,
    })
  )
}

async function main() {
  const env = loadEnv()
  const app = createApp(env)

  try {
    const server = Bun.serve({
      fetch(request, server) {
        return app.fetch(request, { server })
      },
      websocket,
      port: env.port,
      hostname: env.host,
    })

    logServerStarted(env, server)
  } catch (error) {
    logServerStartFailed(env, error)
    process.exit(1)
  }
}

await main()
