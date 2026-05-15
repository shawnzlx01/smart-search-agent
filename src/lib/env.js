import { DEFAULT_WIKI_COMPILE_MAX_ITEMS, DEFAULT_WIKI_SOURCE_MAX_CHARS } from './wiki-defaults.js'

const DEFAULT_PORT = 3000
const DEFAULT_HOST = '0.0.0.0'
const DEFAULT_NODE_ENV = 'development'
const DEFAULT_CORS_ORIGIN = '*'
const DEFAULT_DATA_DIR = 'data'
const DEFAULT_OPENAI_TIMEOUT_MS = 120000
const DEFAULT_RESULT_VALIDATOR_TIMEOUT_MS = 60000
const DEFAULT_GPT_MODEL = 'gpt-5.4-mini'
const DEFAULT_RESULT_VALIDATOR_MODEL = DEFAULT_GPT_MODEL
const DEFAULT_RESULT_VALIDATOR_REASONING_EFFORT = 'low'
const DEFAULT_RESULT_VALIDATOR_VERBOSITY = 'low'
const DEFAULT_WIKI_COMPILE_TIMEOUT_MS = 900000
const DEFAULT_WORKFLOW_DISCOVERY_CONCURRENCY = 5
const DEFAULT_WORKFLOW_DETAIL_CONCURRENCY = 6
const DEFAULT_WORKFLOW_SOURCE_FAILURE_THRESHOLD = 3
const VALID_REASONING_EFFORTS = new Set(['low', 'medium', 'high'])
const VALID_VERBOSITY_LEVELS = new Set(['low', 'medium', 'high'])

function buildDefaultPublicBaseUrl(host, port) {
  const normalizedHost = host === '0.0.0.0' ? '127.0.0.1' : host

  return `http://${normalizedHost}:${port}`
}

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

function parseTimeoutMs(value, fallback) {
  const timeoutMs = Number.parseInt(value ?? '', 10)

  if (Number.isNaN(timeoutMs) || timeoutMs <= 0) {
    return fallback
  }

  return timeoutMs
}

function parseEnumValue(value, allowedValues, fallback) {
  const normalizedValue = value?.trim()

  return allowedValues.has(normalizedValue) ? normalizedValue : fallback
}

function parseBooleanFlag(value) {
  return String(value ?? '').trim().toLowerCase() === 'true'
}

export function loadEnv(env = process.env) {
  const port = parsePort(env.PORT)
  const host = env.HOST?.trim() || DEFAULT_HOST

  return {
    port,
    host,
    nodeEnv: env.NODE_ENV?.trim() || DEFAULT_NODE_ENV,
    corsOrigin: parseCorsOrigin(env.CORS_ORIGIN),
    dataDir: env.DATA_DIR?.trim() || DEFAULT_DATA_DIR,
    publicBaseUrl: env.PUBLIC_BASE_URL?.trim() || buildDefaultPublicBaseUrl(host, port),
    workflowDebugLogs: parseBooleanFlag(env.WORKFLOW_DEBUG_LOGS),
    wikiCompileEnabled: parseBooleanFlag(env.WIKI_COMPILE_ENABLED),
    wikiCompileTimeoutMs: parseTimeoutMs(env.WIKI_COMPILE_TIMEOUT_MS, DEFAULT_WIKI_COMPILE_TIMEOUT_MS),
    wikiCompileMaxItems: parseTimeoutMs(env.WIKI_COMPILE_MAX_ITEMS, DEFAULT_WIKI_COMPILE_MAX_ITEMS),
    wikiSourceMaxChars: parseTimeoutMs(env.WIKI_SOURCE_MAX_CHARS, DEFAULT_WIKI_SOURCE_MAX_CHARS),
    workflowDiscoveryConcurrency: parseTimeoutMs(
      env.WORKFLOW_DISCOVERY_CONCURRENCY,
      DEFAULT_WORKFLOW_DISCOVERY_CONCURRENCY
    ),
    workflowDetailConcurrency: parseTimeoutMs(
      env.WORKFLOW_DETAIL_CONCURRENCY,
      DEFAULT_WORKFLOW_DETAIL_CONCURRENCY
    ),
    workflowSourceFailureThreshold: parseTimeoutMs(
      env.WORKFLOW_SOURCE_FAILURE_THRESHOLD,
      DEFAULT_WORKFLOW_SOURCE_FAILURE_THRESHOLD
    ),
  }
}

export function loadGptModelEnv(env = process.env) {
  const temperature = Number.parseFloat(env.OPENAI_TEMPERATURE ?? '')
  const maxRetries = Number.parseInt(env.OPENAI_MAX_RETRIES ?? '', 10)

  return {
    apiKey: env.OPENAI_API_KEY,
    baseUrl: env.OPENAI_BASE_URL,
    model: env.OPENAI_MODEL?.trim() || DEFAULT_GPT_MODEL,
    temperature: Number.isNaN(temperature) ? 0 : temperature,
    maxRetries: Number.isNaN(maxRetries) ? 2 : maxRetries,
    timeoutMs: parseTimeoutMs(env.OPENAI_TIMEOUT_MS, DEFAULT_OPENAI_TIMEOUT_MS),
    resultValidatorModel: env.RESULT_VALIDATOR_MODEL?.trim() || DEFAULT_RESULT_VALIDATOR_MODEL,
    resultValidatorReasoningEffort: parseEnumValue(
      env.RESULT_VALIDATOR_REASONING_EFFORT,
      VALID_REASONING_EFFORTS,
      DEFAULT_RESULT_VALIDATOR_REASONING_EFFORT
    ),
    resultValidatorVerbosity: parseEnumValue(
      env.RESULT_VALIDATOR_VERBOSITY,
      VALID_VERBOSITY_LEVELS,
      DEFAULT_RESULT_VALIDATOR_VERBOSITY
    ),
    resultValidatorTimeoutMs: parseTimeoutMs(
      env.RESULT_VALIDATOR_TIMEOUT_MS,
      DEFAULT_RESULT_VALIDATOR_TIMEOUT_MS
    ),
  }
}
