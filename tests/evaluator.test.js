import { expect, test } from 'bun:test'
import { AIMessage } from '@langchain/core/messages'
import { zodResponseFormat } from 'openai/helpers/zod'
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

function createStrictSchemaCheckingModelStub(response, calls) {
  return {
    withStructuredOutput(schema, config) {
      zodResponseFormat(schema, 'extract')
      calls.push({ schema, config })

      return {
        async invoke(messages) {
          calls.push(messages)
          return response
        },
      }
    },
  }
}

function createContentBlockMessageModelStub(response, calls) {
  return {
    withStructuredOutput(schema, config) {
      calls.push({ schema, config })

      return {
        async invoke(messages) {
          calls.push(messages)
          return new AIMessage({
            content: [
              {
                type: 'text',
                text: JSON.stringify(response),
              },
            ],
          })
        },
      }
    },
  }
}

function captureConsole(methodName) {
  const originalMethod = console[methodName]
  const entries = []

  console[methodName] = (...args) => {
    entries.push(args.join(' '))
  }

  return {
    entries,
    restore() {
      console[methodName] = originalMethod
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

test('evaluator prompt includes available sources and best-effort policy', async () => {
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
  expect(calls[0][1].content).toContain('"availableSources"')
  expect(calls[0][1].content).toContain('"arxiv.search"')
  expect(calls[0][0].content).toContain('best-effort')
  expect(calls[0][0].content).toContain('不能因为没有理想来源就阻断爬取')
})

test('evaluator structured output schema is compatible with OpenAI strict response formats', async () => {
  const calls = []
  const evaluator = createEvaluatorAgent({
    sourceCatalog: createSourceCatalog(),
    model: createStrictSchemaCheckingModelStub(
      {
        isMatch: false,
        decision: 'revise',
        score: 0.7,
        problems: ['文章维度可优化'],
        blockingProblems: [],
        warnings: ['文章源可补充'],
        keywordAdvice: ['AI Agent 深度文章'],
        sourceAdvice: [],
        retryTargets: [
          {
            type: 'keyword',
            aspectId: null,
            reason: null,
            advice: [' AI Agent 深度文章 '],
          },
        ],
        aspectEvaluations: [
          {
            aspectId: 'articles',
            keywordStatus: null,
            sourceStatus: null,
            bindingStatus: null,
          },
        ],
        retryReason: '需要补充文章关键词',
      },
      calls
    ),
  })

  const result = await evaluator.evaluate({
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

  expect(calls[0]).toEqual(expect.objectContaining({ schema: expect.any(Object) }))
  expect(calls[0].config).toEqual(expect.objectContaining({ method: 'jsonMode' }))
  expect(result.decision).toBe('revise')
  expect(result.retryTargets[0]).toEqual({
    type: 'keyword',
    aspectId: undefined,
    reason: '',
    advice: ['AI Agent 深度文章'],
  })
  expect(result.aspectEvaluations[0]).toEqual({
    aspectId: 'articles',
    keywordStatus: 'unknown',
    sourceStatus: 'unknown',
    bindingStatus: 'unknown',
  })
})

test('evaluator parses jsonMode AIMessage content blocks', async () => {
  const calls = []
  const evaluator = createEvaluatorAgent({
    sourceCatalog: createSourceCatalog(),
    model: createContentBlockMessageModelStub(
      {
        isMatch: true,
        decision: 'accept',
        score: 0.93,
        problems: [],
        blockingProblems: [],
        warnings: [],
        keywordAdvice: [],
        sourceAdvice: [],
        retryTargets: [],
        aspectEvaluations: [],
        retryReason: '',
      },
      calls
    ),
  })

  const result = await evaluator.evaluate({
    query: '最近 AI Agent 方向有哪些热门文章',
    plan: {
      focusTopic: 'AI Agent',
      keywords: ['AI Agent 热门文章'],
      sourcePlans: [
        {
          sourceKey: '36kr.search',
          keywords: ['AI Agent 热门文章'],
          discoveryLimit: 10,
        },
      ],
    },
  })

  expect(calls[0].config).toEqual(expect.objectContaining({ method: 'jsonMode' }))
  expect(result).toEqual(
    expect.objectContaining({
      isMatch: true,
      decision: 'accept',
      score: 0.93,
    })
  )
})

test('evaluator system prompt defines bounded evaluation criteria and output rules', async () => {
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

  expect(calls[0][0].content).toContain('只评估输入 JSON')
  expect(calls[0][0].content).toContain('评估维度')
  expect(calls[0][0].content).toContain('isMatch')
  expect(calls[0][0].content).toContain('score')
  expect(calls[0][0].content).toContain('retryReason')
  expect(calls[0][0].content).toContain('不要进行网页搜索')
})

test('evaluator does not log model prompt or response by default', async () => {
  const capturedConsole = captureConsole('log')
  const response = {
    isMatch: true,
    score: 0.9,
    problems: [],
    keywordAdvice: [],
    sourceAdvice: [],
    retryReason: '',
  }
  const evaluator = createEvaluatorAgent({
    sourceCatalog: createSourceCatalog(),
    model: createCapturingModelStub(response, []),
  })

  try {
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
      attempt: 2,
      taskId: 'task_eval_logs',
      requestId: 'req_eval_logs',
    })
  } finally {
    capturedConsole.restore()
  }

  expect(capturedConsole.entries).toEqual([])
})

test('evaluator does not print prompt or structured response when debug logs are enabled', async () => {
  const capturedConsole = captureConsole('log')
  const response = {
    isMatch: true,
    score: 0.9,
    problems: [],
    keywordAdvice: [],
    sourceAdvice: [],
    retryReason: '',
  }
  const evaluator = createEvaluatorAgent({
    sourceCatalog: createSourceCatalog(),
    model: createCapturingModelStub(response, []),
    debugLogs: true,
  })

  try {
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
      attempt: 2,
      taskId: 'task_eval_logs',
      requestId: 'req_eval_logs',
    })
  } finally {
    capturedConsole.restore()
  }

  expect(capturedConsole.entries).toEqual([])
})

test('evaluator normalizes legacy isMatch response to accept decision', async () => {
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
      []
    ),
  })

  const evaluation = await evaluator.evaluate({
    query: 'AI Agent 热门产品',
    plan: {
      focusTopic: 'AI Agent',
      keywords: ['AI Agent 热门产品'],
      sourcePlans: [
        {
          sourceKey: 'producthunt.posts',
          keywords: ['AI Agent 热门产品'],
          discoveryLimit: 10,
        },
      ],
    },
  })

  expect(evaluation).toEqual(
    expect.objectContaining({
      isMatch: true,
      decision: 'accept',
      retryTargets: [],
      warnings: [],
    })
  )
})

test('evaluator preserves retry targets for local planning retries', async () => {
  const evaluator = createEvaluatorAgent({
    sourceCatalog: createSourceCatalog(),
    model: createCapturingModelStub(
      {
        decision: 'revise',
        score: 0.79,
        blockingProblems: [],
        warnings: ['文章源可补充 medium.search'],
        problems: ['文章源需要补强'],
        keywordAdvice: [],
        sourceAdvice: ['补充 medium.search'],
        retryTargets: [
          {
            type: 'source',
            aspectId: 'articles',
            reason: '文章维度缺少垂直文章源',
            advice: ['medium.search'],
          },
        ],
        aspectEvaluations: [
          {
            aspectId: 'articles',
            keywordStatus: 'ok',
            sourceStatus: 'revise',
            bindingStatus: 'ok',
          },
        ],
        retryReason: '文章源需要补强',
      },
      []
    ),
  })

  const evaluation = await evaluator.evaluate({
    query: '最近 AI Agent 方向有哪些热门文章',
    plan: {
      focusTopic: 'AI Agent',
      keywords: ['AI agent articles'],
      sourcePlans: [
        {
          aspectId: 'articles',
          sourceKey: 'google-news.search',
          keywords: ['AI agent articles'],
          discoveryLimit: 10,
        },
      ],
    },
  })

  expect(evaluation).toEqual(
    expect.objectContaining({
      isMatch: false,
      decision: 'revise',
      score: 0.79,
      warnings: ['文章源可补充 medium.search'],
      retryTargets: [
        {
          type: 'source',
          aspectId: 'articles',
          reason: '文章维度缺少垂直文章源',
          advice: ['medium.search'],
        },
      ],
    })
  )
})

test('evaluator wraps invocation errors without printing console details', async () => {
  const capturedConsole = captureConsole('error')
  const evaluator = createEvaluatorAgent({
    sourceCatalog: createSourceCatalog(),
    model: {
      withStructuredOutput() {
        return {
          async invoke() {
            throw new Error('upstream failed')
          },
        }
      },
    },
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
            keywords: ['AI Agent 热门产品', 'AI Agent 文章'],
            discoveryLimit: 10,
          },
        ],
      },
      attempt: 3,
      taskId: 'task_eval_error',
      requestId: 'req_eval_error',
    })
  } catch (caught) {
    error = caught
  } finally {
    capturedConsole.restore()
  }

  expect(error).toBeTruthy()
  expect(error.code).toBe('EVALUATOR_INVOCATION_FAILED')
  expect(capturedConsole.entries).toEqual([])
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
