# Repository Guidelines

## Project Structure & Module Organization
`src/index.js` is the Bun entrypoint: it loads environment values and starts the server. `src/app.js` composes the Hono app, middleware, CORS, and error handling. Keep route handlers in `src/routes/`, request-wide concerns in `src/middlewares/`, and config helpers in `src/lib/`. Current examples are `src/routes/api.js`, `src/middlewares/request-context.js`, and `src/lib/env.js`. Planning artifacts live under `docs/superpowers/`. Use `.env.example` as the source of supported local settings.

## Build, Test, and Development Commands
Run `bun install` after dependency changes to refresh `bun.lock`. Use `bun run dev` for local development with hot reload and `bun run start` for a normal boot. There is no build step yet because the service runs directly on Bun. For a quick smoke test, start the app and run `curl http://127.0.0.1:3000/api/ping`.

## Coding Style & Naming Conventions
Follow the existing JavaScript style: ES modules, 2-space indentation, single quotes, no semicolons, and explicit `.js` import paths. Prefer small modules and named exports. Use `createXRouter` for route factories, camelCase for functions and variables, `DEFAULT_*` for constants, and kebab-case for filenames such as `request-context.js`. Keep handlers JSON-first and preserve `requestId` in logs and API responses when applicable.

## Testing Guidelines
Automated tests are not configured yet, so every change needs a manual verification note. At minimum, run `bun run dev` and exercise the affected endpoint or config path with `curl`. When adding tests, place them in a `tests/` directory or beside the module being tested, add a `bun test` script in `package.json`, and cover one success case plus one failure case for each new route or parser.

## Commit & Pull Request Guidelines
This checkout does not include `.git` metadata, so commit conventions cannot be derived from local history. Use short, imperative subjects such as `add ping route logging` or `refactor env parsing`. Keep pull requests focused, describe behavior changes, list manual verification steps, and include example requests or JSON responses for API contract changes. Mention any `.env` or CORS impact explicitly.
