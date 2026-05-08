import { Hono } from 'hono'
import { serveStatic } from 'hono/bun'
import { cors } from 'hono/cors'
import { logger } from 'hono/logger'
import { requestId } from 'hono/request-id'
import { loadEnv } from './lib/env.js'
import { requestContext } from './middlewares/request-context.js'
import { createApiRouter } from './routes/api.js'
import { createDataRouter } from './routes/data.js'
import { createTaskEventHub } from './lib/task-events.js'
import { createSearchService } from './services/search-service.js'

function buildCorsOptions(corsOrigin) {
  return {
    origin: corsOrigin,
    allowHeaders: ['Content-Type', 'Authorization', 'X-Request-Id'],
    allowMethods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    exposeHeaders: ['X-Request-Id'],
    maxAge: 86400,
  }
}

export function createApp(config = loadEnv(), services = {}) {
  const normalizedConfig = {
    ...loadEnv(),
    ...config,
  }
  const app = new Hono()
  const taskEvents = services.taskEvents ?? createTaskEventHub({ dataDir: normalizedConfig.dataDir })
  const searchService =
    services.searchService ??
    createSearchService({
      dataDir: normalizedConfig.dataDir,
      publicBaseUrl: normalizedConfig.publicBaseUrl,
      workflowDebugLogs: normalizedConfig.workflowDebugLogs,
      workflowDiscoveryConcurrency: normalizedConfig.workflowDiscoveryConcurrency,
      workflowDetailConcurrency: normalizedConfig.workflowDetailConcurrency,
      workflowSourceFailureThreshold: normalizedConfig.workflowSourceFailureThreshold,
      wikiCompileEnabled: normalizedConfig.wikiCompileEnabled,
      wikiCompileTimeoutMs: normalizedConfig.wikiCompileTimeoutMs,
      wikiCompileMaxItems: normalizedConfig.wikiCompileMaxItems,
      wikiSourceMaxChars: normalizedConfig.wikiSourceMaxChars,
      taskEvents,
    })

  app.use('*', requestId())
  app.use('*', logger())
  app.use('*', requestContext)
  app.use('/api/*', cors(buildCorsOptions(normalizedConfig.corsOrigin)))

  app.get('/', serveStatic({ path: './public/index.html' }))
  app.get('/assets/*', serveStatic({ root: './public' }))
  app.route('/api', createApiRouter({ searchService, taskEvents }))
  app.route('/data', createDataRouter({ dataDir: normalizedConfig.dataDir }))
  app.notFound((c) => {
    const currentRequestId = c.get('requestId') ?? null
    return c.json({ code: 404, message: 'NOT_FOUND', requestId: currentRequestId }, 404)
  })

  app.onError((error, c) => {
    const currentRequestId = c.get('requestId') ?? null
    console.error(JSON.stringify({ level: 'error', requestId: currentRequestId, message: error.message }))
    return c.json({ code: 500, message: '服务器内部错误', requestId: currentRequestId }, 500)
  })

  return app
}
