import { ChatOpenAI } from '@langchain/openai'
import { loadGptModelEnv } from './env.js'

export function createChatOpenAI(env = loadGptModelEnv()) {
  if (!env.apiKey || !env.model) {
    return null
  }

  return new ChatOpenAI({
    model: env.model,
    apiKey: env.apiKey,
    temperature: env.temperature,
    maxRetries: env.maxRetries,
    timeout: env.timeoutMs,
    configuration: env.baseUrl
      ? {
          baseURL: env.baseUrl,
        }
      : undefined,
  })
}
