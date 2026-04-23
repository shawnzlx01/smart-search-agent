const DEFAULT_PORT = 3000
const DEFAULT_HOST = '0.0.0.0'
const DEFAULT_NODE_ENV = 'development'
const DEFAULT_CORS_ORIGIN = '*'
const DEFAULT_DATA_DIR = 'data'
const DEFAULT_OPENAI_TIMEOUT_MS = 15000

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

function parseTimeoutMs(value) {
  const timeoutMs = Number.parseInt(value ?? '', 10)

  if (Number.isNaN(timeoutMs) || timeoutMs <= 0) {
    return DEFAULT_OPENAI_TIMEOUT_MS
  }

  return timeoutMs
}

export function loadEnv(env = process.env) {
  return {
    port: parsePort(env.PORT),
    host: env.HOST?.trim() || DEFAULT_HOST,
    nodeEnv: env.NODE_ENV?.trim() || DEFAULT_NODE_ENV,
    corsOrigin: parseCorsOrigin(env.CORS_ORIGIN),
    dataDir: env.DATA_DIR?.trim() || DEFAULT_DATA_DIR,
  }
}

export function loadGptModelEnv(env = process.env) {
  const temperature = Number.parseFloat(env.OPENAI_TEMPERATURE ?? '')
  const maxRetries = Number.parseInt(env.OPENAI_MAX_RETRIES ?? '', 10)

  return {
    apiKey: env.OPENAI_API_KEY,
    baseUrl: env.OPENAI_BASE_URL,
    model: env.OPENAI_MODEL?.trim() || 'gpt-4.1-mini',
    temperature: Number.isNaN(temperature) ? 0 : temperature,
    maxRetries: Number.isNaN(maxRetries) ? 2 : maxRetries,
    timeoutMs: parseTimeoutMs(env.OPENAI_TIMEOUT_MS),
  }
}
