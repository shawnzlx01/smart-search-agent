import { ChatOpenAI } from '@langchain/openai'
import { loadGptModelEnv } from './lib/env.js'
export function createChatOpenAI() {
  const config = loadGptModelEnv()
  return new ChatOpenAI({
    modelName: config.model,
    apiKey: config.apiKey,
    configuration: {
      baseURL: config.baseUrl
    }
  })
}

