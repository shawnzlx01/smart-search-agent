import { createMiddleware } from 'hono/factory'

export const requestContext = createMiddleware(async (c, next) => {
  const requestId = c.get('requestId') ?? crypto.randomUUID()

  c.set('requestId', requestId)

  await next()

  c.header('X-Request-Id', requestId)
})
