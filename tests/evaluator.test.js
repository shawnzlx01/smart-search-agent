import { expect, test } from 'bun:test'
import { createEvaluatorAgent } from '../src/agents/evaluator.js'
import { createSourceCatalog } from '../src/lib/source-catalog.js'

function createCapturingModelStub(response, calls) {
  return {
    withStructuredOutput() {
      return {
        async invoke(messages) {
          calls.push(messages)
          return response
        },
      }
    },
  }
}

test('evaluator fails when no llm model is available', async () => {
  const evaluator = createEvaluatorAgent({
    sourceCatalog: createSourceCatalog(),
    model: null,
  })
  let error = null

  try {
    await evaluator.evaluate({
      query: '最近 AI Agent 方向有哪些热门产品、文章和讨论',
      plan: {
        focusTopic: 'AI Agent',
        keywords: ['AI Agent 热门产品', 'AI Agent 文章', 'AI Agent 讨论'],
        sourcePlans: [
          {
            sourceKey: '36kr.search',
            keywords: ['AI Agent 热门产品', 'AI Agent 文章', 'AI Agent 讨论'],
            discoveryLimit: 10,
          },
        ],
      },
      attempt: 1,
    })
  } catch (caught) {
    error = caught
  }

  expect(error).toBeTruthy()
  expect(error.code).toBe('EVALUATOR_MODEL_REQUIRED')
})

test('evaluator prompt excludes supportedSources payload', async () => {
  const calls = []
  const evaluator = createEvaluatorAgent({
    sourceCatalog: createSourceCatalog(),
    model: createCapturingModelStub(
      {
        isMatch: true,
        score: 0.9,
        problems: [],
        keywordAdvice: [],
        sourceAdvice: [],
        retryReason: '',
      },
      calls
    ),
  })

  await evaluator.evaluate({
    query: '最近 AI Agent 方向有哪些热门产品、文章和讨论',
    plan: {
      focusTopic: 'AI Agent',
      keywords: ['AI Agent 热门产品', 'AI Agent 文章', 'AI Agent 讨论'],
      sourcePlans: [
        {
          sourceKey: '36kr.search',
          keywords: ['AI Agent 热门产品', 'AI Agent 文章'],
          discoveryLimit: 10,
        },
      ],
    },
  })

  expect(calls).toHaveLength(1)
  expect(calls[0][1].content).toContain('"query"')
  expect(calls[0][1].content).toContain('"plan"')
  expect(calls[0][1].content).not.toContain('supportedSources')
})

test('evaluator times out when model invocation does not return', async () => {
  const evaluator = createEvaluatorAgent({
    sourceCatalog: createSourceCatalog(),
    timeoutMs: 5,
    model: {
      withStructuredOutput() {
        return {
          async invoke() {
            return new Promise(() => {})
          },
        }
      },
    },
  })

  const outcome = await Promise.race([
    evaluator.evaluate({
      query: '最近 AI Agent 方向有哪些热门产品、文章和讨论',
      plan: {
        focusTopic: 'AI Agent',
        keywords: ['AI Agent 热门产品', 'AI Agent 文章', 'AI Agent 讨论'],
        sourcePlans: [
          {
            sourceKey: '36kr.search',
            keywords: ['AI Agent 热门产品', 'AI Agent 文章'],
            discoveryLimit: 10,
          },
        ],
      },
    }),
    new Promise((resolve) => {
      setTimeout(() => resolve('timed_out_waiting_for_agent'), 30)
    }),
  ]).catch((error) => error)

  expect(outcome).toBeInstanceOf(Error)
  expect(outcome.code).toBe('EVALUATOR_TIMEOUT')
})
