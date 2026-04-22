import { Hono } from 'hono'
import { cors } from 'hono/cors'
import { logger } from 'hono/logger'
import { requestId } from 'hono/request-id'
import { requestContext } from './middlewares/request-context.js'
import { createApiRouter } from './routes/api.js'


const SERVICE_NAME = 'smart-search-agent'
function buildCorsOptions(corsOrigin) {
  return {
    origin: corsOrigin,
    allowHeaders: ['Content-Type', 'Authorization', 'X-Request-Id'],
    allowMethods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    exposeHeaders: ['X-Request-Id'],
    maxAge: 86400,
  }
}

export function createApp(config) {
  const app = new Hono()

  app.use('*', requestId())
  app.use('*', logger())
  app.use('*', requestContext)
  app.use('/api/*', cors(buildCorsOptions(config.corsOrigin)))

  app.route('/api', createApiRouter())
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
