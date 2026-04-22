# Hono + Bun API Service Design

## Summary

Build a lightweight API service in JavaScript using Hono, running on Bun.
The initial version is an API-only service with common middleware and a small,
maintainable module split suitable for adding business endpoints later.

Confirmed scope:

- JavaScript only
- Bun runtime
- Hono web framework
- API service, no HTML page
- Common middleware included
- No tests in v1

## Goals

- Start locally with Bun using a simple command
- Keep the first version small but not single-file
- Provide a clean `/api/*` expansion point for future endpoints
- Include standard operational basics: health check, request logging, CORS,
  request ID, 404 handling, and centralized error handling

## Non-Goals

- No TypeScript
- No database integration
- No authentication
- No business feature implementation beyond a sample API route
- No test setup in v1
- No deployment configuration in this iteration

## Recommended Approach

Use a lightweight modular structure:

- `src/index.js` for Bun startup only
- `src/app.js` for Hono app composition
- `src/routes/*.js` for route modules
- `src/lib/env.js` for environment parsing
- `src/middlewares/*.js` for request-level concerns

This keeps the first version simple while avoiding the maintenance problems of a
single-file app. A heavier feature-based or controller/service architecture is
unnecessary at this stage because the project starts from an empty directory and
only needs a reliable API foundation.

## Architecture

### File Structure

```text
.
├── package.json
├── .gitignore
├── .env.example
└── src
    ├── index.js
    ├── app.js
    ├── lib
    │   └── env.js
    ├── middlewares
    │   └── request-context.js
    └── routes
        ├── health.js
        └── api.js
```

### Responsibilities

- `package.json`
  Defines package metadata, dependencies, and Bun scripts.
- `.gitignore`
  Ignores install artifacts, env files, and runtime output where relevant.
- `.env.example`
  Documents supported environment variables.
- `src/index.js`
  Reads runtime config and starts the server with Bun.
- `src/app.js`
  Creates the Hono app, installs middleware, mounts routes, and defines
  not-found and error responses.
- `src/lib/env.js`
  Normalizes environment variables and applies defaults.
- `src/middlewares/request-context.js`
  Makes a request ID available for handlers and responses.
- `src/routes/health.js`
  Exposes a health endpoint for uptime and status checks.
- `src/routes/api.js`
  Exposes a sample API endpoint under `/api`.

## Routing Design

### `GET /health`

Purpose:
Service liveness and quick diagnostics.

Response body:

```json
{
  "ok": true,
  "service": "smart-search-agent",
  "timestamp": "2026-04-22T06:00:00.000Z",
  "uptime": 12.34
}
```

Notes:

- `timestamp` is generated at response time in ISO-8601 format
- `uptime` comes from Bun/Node-compatible process uptime information

### `GET /api/ping`

Purpose:
Simple example endpoint proving the `/api/*` prefix, middleware chain, and JSON
response conventions are wired correctly.

Response body:

```json
{
  "ok": true,
  "message": "pong",
  "requestId": "req_demo_123456"
}
```

## Middleware Design

### Included Middleware

- Request ID
- Request logging
- CORS

### Order

1. Request ID generation or propagation
2. Logger
3. CORS on `/api/*`
4. Route handlers
5. Not-found handler or centralized error handler

### Rationale

- Request ID must run first so every subsequent log and error can reference the
  same identifier.
- Logger should run early to capture the request lifecycle.
- CORS should apply to API routes before the route handler executes.

## Error Handling

All non-success responses should use a consistent JSON shape.

Example:

```json
{
  "ok": false,
  "error": {
    "code": "NOT_FOUND",
    "message": "Route not found"
  },
  "requestId": "req_demo_123456"
}
```

### Rules

- Unknown route returns HTTP `404`
- Unhandled exception returns HTTP `500`
- Production responses do not expose stack traces
- Response headers include `X-Request-Id`
- Error responses include `requestId` in the body when available

## Environment Variables

Supported variables:

- `PORT`
  Default: `3000`
- `HOST`
  Default: `0.0.0.0`
- `NODE_ENV`
  Default: `development`
- `CORS_ORIGIN`
  Default: `*`

### `CORS_ORIGIN` Behavior

- `*` allows any origin
- A comma-separated list is allowed for explicit origins
- Example:
  `http://localhost:3000,https://example.com`

## Run Experience

Scripts:

- `bun run dev`
  Starts the service with hot reload
- `bun run start`
  Starts the service normally

Expected local flow:

1. Install dependencies with Bun
2. Copy `.env.example` to `.env` if customization is needed
3. Run `bun run dev`
4. Verify `GET /health` and `GET /api/ping`

## Operational Conventions

- All endpoints return JSON in v1
- The service name is `smart-search-agent`
- The app should be ready for adding more route modules under `/api`
- Middleware and routing choices should stay minimal and explicit

## Testing Strategy

No automated tests are included in v1 by request.

This means implementation verification will rely on:

- dependency installation success
- server startup success
- manual endpoint checks for `/health` and `/api/ping`

If tests are added later, the first candidates are HTTP-level checks for:

- `GET /health`
- `GET /api/ping`
- 404 JSON response shape
- centralized 500 response shape

## Risks and Tradeoffs

- Skipping tests keeps setup light but increases regression risk for later
  changes.
- A lightweight module split is appropriate now, but if business logic grows,
  the project may later need a feature-oriented structure.
- Allowing `*` for CORS by default is convenient for local development but may
  need tightening in non-local environments.

## Implementation Notes

- Use official Hono middleware where available for logger, CORS, and request ID
- Start the server using Bun runtime APIs
- Keep code ASCII-only unless existing files require otherwise
- Prefer readable JSON responses over abstraction-heavy helpers in v1

## Open Constraints

- The current directory is not a git repository, so the design document cannot
  be committed as part of this workflow unless git is initialized separately.
