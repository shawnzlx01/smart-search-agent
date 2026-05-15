import { expect, test } from 'bun:test'
import { loadEnv, loadGptModelEnv } from '../src/lib/env.js'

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

test('loadEnv exposes wiki subset controls with defaults and overrides', () => {
  const defaultEnv = loadEnv({})
  const overriddenEnv = loadEnv({
    WIKI_COMPILE_MAX_ITEMS: '16',
    WIKI_SOURCE_MAX_CHARS: '24000',
  })

  expect(defaultEnv.wikiCompileMaxItems).toBe(12)
  expect(defaultEnv.wikiSourceMaxChars).toBe(12000)
  expect(overriddenEnv.wikiCompileMaxItems).toBe(16)
  expect(overriddenEnv.wikiSourceMaxChars).toBe(24000)
})

test('loadEnv keeps wiki compilation disabled unless explicitly enabled', () => {
  expect(loadEnv({}).wikiCompileEnabled).toBe(false)
  expect(loadEnv({ WIKI_COMPILE_ENABLED: 'false' }).wikiCompileEnabled).toBe(false)
  expect(loadEnv({ WIKI_COMPILE_ENABLED: '1' }).wikiCompileEnabled).toBe(false)
  expect(loadEnv({ WIKI_COMPILE_ENABLED: 'true' }).wikiCompileEnabled).toBe(true)
  expect(loadEnv({ WIKI_COMPILE_ENABLED: ' TRUE ' }).wikiCompileEnabled).toBe(true)
})

test('loadEnv exposes workflow throughput controls with safe defaults and overrides', () => {
  const defaultEnv = loadEnv({})
  const overriddenEnv = loadEnv({
    WORKFLOW_DISCOVERY_CONCURRENCY: '7',
    WORKFLOW_DETAIL_CONCURRENCY: '6',
    WORKFLOW_SOURCE_FAILURE_THRESHOLD: '4',
  })
  const invalidEnv = loadEnv({
    WORKFLOW_DISCOVERY_CONCURRENCY: '0',
    WORKFLOW_DETAIL_CONCURRENCY: '-1',
    WORKFLOW_SOURCE_FAILURE_THRESHOLD: 'not-a-number',
  })

  expect(defaultEnv.workflowDiscoveryConcurrency).toBe(5)
  expect(defaultEnv.workflowDetailConcurrency).toBe(6)
  expect(defaultEnv.workflowSourceFailureThreshold).toBe(3)
  expect(overriddenEnv.workflowDiscoveryConcurrency).toBe(7)
  expect(overriddenEnv.workflowDetailConcurrency).toBe(6)
  expect(overriddenEnv.workflowSourceFailureThreshold).toBe(4)
  expect(invalidEnv.workflowDiscoveryConcurrency).toBe(5)
  expect(invalidEnv.workflowDetailConcurrency).toBe(6)
  expect(invalidEnv.workflowSourceFailureThreshold).toBe(3)
})

test('loadEnv keeps workflow debug logs disabled unless explicitly enabled', () => {
  expect(loadEnv({}).workflowDebugLogs).toBe(false)
  expect(loadEnv({ WORKFLOW_DEBUG_LOGS: 'false' }).workflowDebugLogs).toBe(false)
  expect(loadEnv({ WORKFLOW_DEBUG_LOGS: '1' }).workflowDebugLogs).toBe(false)
  expect(loadEnv({ WORKFLOW_DEBUG_LOGS: 'true' }).workflowDebugLogs).toBe(true)
  expect(loadEnv({ WORKFLOW_DEBUG_LOGS: ' TRUE ' }).workflowDebugLogs).toBe(true)
})

test('loadGptModelEnv exposes longer model timeout defaults and overrides', () => {
  const defaultEnv = loadGptModelEnv({})
  const overriddenEnv = loadGptModelEnv({
    OPENAI_TIMEOUT_MS: '15000',
    RESULT_VALIDATOR_TIMEOUT_MS: '90000',
  })

  expect(defaultEnv.model).toBe('gpt-5.4-mini')
  expect(defaultEnv.timeoutMs).toBe(120000)
  expect(defaultEnv.resultValidatorTimeoutMs).toBe(60000)
  expect(overriddenEnv.timeoutMs).toBe(15000)
  expect(overriddenEnv.resultValidatorTimeoutMs).toBe(90000)
})

test('loadGptModelEnv uses a fast low-effort model for result validation by default', () => {
  const defaultEnv = loadGptModelEnv({})
  const overriddenEnv = loadGptModelEnv({
    RESULT_VALIDATOR_MODEL: 'custom-result-model',
    RESULT_VALIDATOR_REASONING_EFFORT: 'medium',
    RESULT_VALIDATOR_VERBOSITY: 'medium',
  })

  expect(defaultEnv.resultValidatorModel).toBe('gpt-5.4-mini')
  expect(defaultEnv.resultValidatorReasoningEffort).toBe('low')
  expect(defaultEnv.resultValidatorVerbosity).toBe('low')
  expect(overriddenEnv.resultValidatorModel).toBe('custom-result-model')
  expect(overriddenEnv.resultValidatorReasoningEffort).toBe('medium')
  expect(overriddenEnv.resultValidatorVerbosity).toBe('medium')
})
