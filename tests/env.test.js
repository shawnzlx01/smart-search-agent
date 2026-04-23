import { expect, test } from 'bun:test'
import { loadEnv } from '../src/lib/env.js'

test('loadEnv exposes wiki compile timeout with a larger default', () => {
  const env = loadEnv({
    PORT: '3100',
    HOST: '127.0.0.1',
  })

  expect(env.wikiCompileTimeoutMs).toBe(900000)
})

test('loadEnv parses WIKI_COMPILE_TIMEOUT_MS override', () => {
  const env = loadEnv({
    WIKI_COMPILE_TIMEOUT_MS: '1200000',
  })

  expect(env.wikiCompileTimeoutMs).toBe(1200000)
})
