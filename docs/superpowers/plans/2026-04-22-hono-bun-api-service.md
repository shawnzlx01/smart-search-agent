# Hono + Bun API Service Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build a JavaScript API-only Hono service that runs on Bun with modular routes, request IDs, request logging, CORS, centralized errors, and environment-based startup.

**Architecture:** Use a lightweight module split with `src/index.js` for Bun startup, `src/app.js` for app composition, dedicated route modules for `/health` and `/api/ping`, a focused environment parser, and one request-context middleware for response headers and request logging. Automated tests are intentionally omitted in v1 per user request, so verification relies on dependency install, server startup, and HTTP checks.

**Tech Stack:** JavaScript, Bun, Hono

---

## File Structure

- Create: `package.json`
- Create: `.gitignore`
- Create: `.env.example`
- Create: `src/index.js`
- Create: `src/app.js`
- Create: `src/lib/env.js`
- Create: `src/middlewares/request-context.js`
- Create: `src/routes/health.js`
- Create: `src/routes/api.js`

## Task 1: Scaffold the Bun project

**Files:**
- Create: `package.json`
- Create: `.gitignore`
- Create: `.env.example`

- [ ] **Step 1: Create the package manifest**

```json
{
  "name": "smart-search-agent",
  "version": "1.0.0",
  "private": true,
  "type": "module",
  "scripts": {
    "dev": "bun run --hot src/index.js",
    "start": "bun run src/index.js"
  },
  "dependencies": {
    "hono": "^4.0.0"
  }
}
```

- [ ] **Step 2: Add ignore rules for Bun and env files**

```gitignore
node_modules
bun.lock
.env
.DS_Store
```

- [ ] **Step 3: Add the documented environment variables**

```dotenv
PORT=3000
HOST=0.0.0.0
NODE_ENV=development
CORS_ORIGIN=*
```

- [ ] **Step 4: Install dependencies**

Run: `bun install`
Expected: Bun creates `node_modules` and `bun.lock` successfully

## Task 2: Implement runtime configuration and app composition

**Files:**
- Create: `src/lib/env.js`
- Create: `src/middlewares/request-context.js`
- Create: `src/routes/health.js`
- Create: `src/routes/api.js`
- Create: `src/app.js`
- Create: `src/index.js`

- [ ] **Step 1: Implement environment parsing**

```js
const DEFAULT_PORT = 3000
const DEFAULT_HOST = '0.0.0.0'
const DEFAULT_NODE_ENV = 'development'
const DEFAULT_CORS_ORIGIN = '*'

function parsePort(value) {
  const port = Number.parseInt(value ?? '', 10)
  if (Number.isNaN(port) || port <= 0) {
    return DEFAULT_PORT
  }
  return port
}

function parseCorsOrigin(value) {
  const rawValue = value?.trim()
  if (!rawValue || rawValue === DEFAULT_CORS_ORIGIN) {
    return DEFAULT_CORS_ORIGIN
  }

  const origins = rawValue
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean)

  return origins.length > 0 ? origins : DEFAULT_CORS_ORIGIN
}

export function loadEnv(env = process.env) {
  return {
    port: parsePort(env.PORT),
    host: env.HOST?.trim() || DEFAULT_HOST,
    nodeEnv: env.NODE_ENV?.trim() || DEFAULT_NODE_ENV,
    corsOrigin: parseCorsOrigin(env.CORS_ORIGIN),
  }
}
```

- [ ] **Step 2: Implement request context and logging middleware**

```js
import { createMiddleware } from 'hono/factory'

export const requestContext = createMiddleware(async (c, next) => {
  const requestId = c.get('requestId') ?? crypto.randomUUID()
  const startedAt = performance.now()

  c.set('requestId', requestId)

  await next()

  const durationMs = Math.round((performance.now() - startedAt) * 100) / 100
  c.header('X-Request-Id', requestId)

  console.log(
    JSON.stringify({
      level: 'info',
      requestId,
      method: c.req.method,
      path: new URL(c.req.url).pathname,
      status: c.res.status,
      durationMs,
    })
  )
})
```

- [ ] **Step 3: Implement the health route**

```js
import { Hono } from 'hono'

export function createHealthRouter({ serviceName }) {
  const app = new Hono()

  app.get('/health', (c) => {
    return c.json({
      ok: true,
      service: serviceName,
      timestamp: new Date().toISOString(),
      uptime: Math.round(process.uptime() * 100) / 100,
    })
  })

  return app
}
```

- [ ] **Step 4: Implement the sample API route**

```js
import { Hono } from 'hono'

export function createApiRouter() {
  const app = new Hono()

  app.get('/ping', (c) => {
    return c.json({
      ok: true,
      message: 'pong',
      requestId: c.get('requestId') ?? null,
    })
  })

  return app
}
```

- [ ] **Step 5: Compose the Hono application**

```js
import { Hono } from 'hono'
import { cors } from 'hono/cors'
import { requestId } from 'hono/request-id'
import { loadEnv } from './lib/env.js'
import { requestContext } from './middlewares/request-context.js'
import { createApiRouter } from './routes/api.js'
import { createHealthRouter } from './routes/health.js'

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

export function createApp(config = loadEnv()) {
  const app = new Hono()

  app.use('*', requestId())
  app.use('*', requestContext)
  app.use('/api/*', cors(buildCorsOptions(config.corsOrigin)))

  app.route('/', createHealthRouter({ serviceName: SERVICE_NAME }))
  app.route('/api', createApiRouter())

  app.notFound((c) => {
    const currentRequestId = c.get('requestId') ?? null
    return c.json(
      {
        ok: false,
        error: {
          code: 'NOT_FOUND',
          message: 'Route not found',
        },
        requestId: currentRequestId,
      },
      404
    )
  })

  app.onError((error, c) => {
    const currentRequestId = c.get('requestId') ?? null

    console.error(
      JSON.stringify({
        level: 'error',
        requestId: currentRequestId,
        message: error.message,
      })
    )

    return c.json(
      {
        ok: false,
        error: {
          code: 'INTERNAL_SERVER_ERROR',
          message:
            config.nodeEnv === 'production'
              ? 'Internal server error'
              : error.message,
        },
        requestId: currentRequestId,
      },
      500
    )
  })

  return app
}
```

- [ ] **Step 6: Start the server with Bun**

```js
import { createApp } from './app.js'
import { loadEnv } from './lib/env.js'

const env = loadEnv()
const app = createApp(env)

const server = Bun.serve({
  fetch: app.fetch,
  port: env.port,
  hostname: env.host,
})

console.log(
  JSON.stringify({
    level: 'info',
    message: 'server_started',
    url: server.url.toString(),
    nodeEnv: env.nodeEnv,
  })
)
```

## Task 3: Verify startup and HTTP responses

**Files:**
- Verify: `src/index.js`
- Verify: `src/app.js`
- Verify: `src/routes/health.js`
- Verify: `src/routes/api.js`

- [ ] **Step 1: Start the server**

Run: `bun run start`
Expected: Process starts and logs a `server_started` line with the local URL

- [ ] **Step 2: Verify the health endpoint**

Run: `curl -i http://127.0.0.1:3000/health`
Expected: HTTP `200` with JSON body containing `ok`, `service`, `timestamp`, and `uptime`

- [ ] **Step 3: Verify the sample API endpoint**

Run: `curl -i http://127.0.0.1:3000/api/ping`
Expected: HTTP `200` with JSON body containing `ok`, `message`, `requestId`, and the `X-Request-Id` response header

- [ ] **Step 4: Verify the 404 shape**

Run: `curl -i http://127.0.0.1:3000/not-found`
Expected: HTTP `404` with JSON body containing `ok: false`, `error.code: NOT_FOUND`, and `requestId`

## Self-Review

- Spec coverage checked: startup, modular structure, `/health`, `/api/ping`, request ID, request logging, CORS, 404 handling, centralized error handling, and environment variables are all mapped to tasks above.
- Placeholder scan checked: no `TBD`, `TODO`, or deferred implementation text remains.
- Consistency checked: file paths, route names, environment variables, and response property names match the approved spec.

## Execution Note

This directory is not a git repository, so the plan intentionally omits commit and branch-management steps from the standard workflow.
