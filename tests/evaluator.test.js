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

test('evaluator logs prompt and structured response for each model invocation', async () => {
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

  const logs = capturedConsole.entries.map((entry) => JSON.parse(entry))
  const promptLog = logs.find((entry) => entry.message === 'evaluator_model_prompt')
  const responseLog = logs.find((entry) => entry.message === 'evaluator_model_response')

  expect(promptLog).toEqual(
    expect.objectContaining({
      level: 'info',
      message: 'evaluator_model_prompt',
      node: 'evaluator',
      attempt: 2,
      taskId: 'task_eval_logs',
      requestId: 'req_eval_logs',
      prompt: expect.any(Array),
    })
  )
  expect(promptLog.prompt[1].content).toContain('"query"')
  expect(promptLog.prompt[1].content).toContain('"plan"')
  expect(responseLog).toEqual(
    expect.objectContaining({
      level: 'info',
      message: 'evaluator_model_response',
      node: 'evaluator',
      attempt: 2,
      taskId: 'task_eval_logs',
      requestId: 'req_eval_logs',
      response,
    })
  )
})

test('evaluator logs invocation errors with wrapped error code', async () => {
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

  const logs = capturedConsole.entries.map((entry) => JSON.parse(entry))

  expect(error).toBeTruthy()
  expect(error.code).toBe('EVALUATOR_INVOCATION_FAILED')
  expect(logs).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        level: 'error',
        message: 'evaluator_model_error',
        node: 'evaluator',
        attempt: 3,
        taskId: 'task_eval_error',
        requestId: 'req_eval_error',
        code: 'EVALUATOR_INVOCATION_FAILED',
        detail: 'upstream failed',
      }),
    ])
  )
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
