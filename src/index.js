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

async function main() {
  const env = loadEnv()
  const app = createApp(env)
  try {
    const server = Bun.serve({
      fetch: app.fetch,
      port: env.port,
      hostname: env.host,
    })

    logServerStarted(env, server)
  } catch (error) {
    console.error(error)
    process.exit(1)
  }
}

await main()
