import { expect, test } from 'bun:test'
import { createChatOpenAI } from '../src/lib/openai.js'

test('createChatOpenAI passes reasoning effort and verbosity through to the chat model', () => {
  const model = createChatOpenAI({
    apiKey: 'test-key',
    model: 'gpt-5.4-mini',
    temperature: 0,
    maxRetries: 0,
    timeoutMs: 60000,
    reasoningEffort: 'low',
    verbosity: 'low',
  })

  expect(model.model).toBe('gpt-5.4-mini')
  expect(model.reasoning).toEqual({ effort: 'low' })
  expect(model.verbosity).toBe('low')
  expect(model.timeout).toBe(60000)
})
