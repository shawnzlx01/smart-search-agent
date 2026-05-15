import { expect, test } from 'bun:test'
import { AIMessage } from '@langchain/core/messages'
import { zodResponseFormat } from 'openai/helpers/zod'
import { createPlannerAgent } from '../src/agents/planner.js'
import { createSourceCatalog } from '../src/lib/source-catalog.js'

function createModelStub(response) {
  return {
    withStructuredOutput() {
      return {
        async invoke() {
          return response
        },
      }
    },
  }
}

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

function createFailingModelStub() {
  return {
    withStructuredOutput() {
      return {
        async invoke() {
          throw new Error('model should not be called')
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
        async invoke() {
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
        async invoke() {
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

test('planner fails when no llm model is available', async () => {
  const planner = createPlannerAgent({
    sourceCatalog: createSourceCatalog(),
    model: null,
  })
  let error = null

  try {
    await planner.plan({
      query: '最近 AI Agent 方向有哪些热门产品、文章和讨论',
      feedback: null,
      attempt: 1,
    })
  } catch (caught) {
    error = caught
  }

  expect(error).toBeTruthy()
  expect(error.code).toBe('PLANNER_MODEL_REQUIRED')
})

test('planner fails when llm returns no valid source plans', async () => {
  const planner = createPlannerAgent({
    sourceCatalog: createSourceCatalog(),
    model: createModelStub({
      focusTopic: 'AI Agent',
      keywords: ['AI Agent 热门产品', 'AI Agent 文章', 'AI Agent 讨论'],
      sourcePlans: [
        {
          sourceKey: 'not-exists.search',
          keywords: ['AI Agent 热门产品'],
          discoveryLimit: 10,
        },
      ],
    }),
  })
  let error = null

  try {
    await planner.plan({
      query: '最近 AI Agent 方向有哪些热门产品、文章和讨论',
      feedback: null,
      attempt: 1,
    })
  } catch (caught) {
    error = caught
  }

  expect(error).toBeTruthy()
  expect(error.code).toBe('PLANNER_SOURCE_PLAN_INVALID')
})

test('planner prompt follows the search intent analysis template', async () => {
  const calls = []
  const planner = createPlannerAgent({
    sourceCatalog: createSourceCatalog(),
    model: createCapturingModelStub(
      {
        focusTopic: 'LangGraph',
        keywords: ['LangGraph search agent', 'keyword extraction'],
        sourcePlans: [
          {
            sourceKey: 'zhihu.search',
            keywords: ['LangGraph search agent', 'keyword extraction'],
            discoveryLimit: 5,
          },
        ],
      },
      calls
    ),
  })

  await planner.plan({
    query: '我想知道如何用 LangGraph 开发一个能自动拆分关键词的搜索智能体？',
    feedback: null,
    attempt: 1,
  })

  expect(calls).toHaveLength(1)
  expect(calls[0][0].content).toContain('你是一个专业的搜索意图分析专家')
  expect(calls[0][0].content).toContain('### 工作流程')
  expect(calls[0][0].content).toContain('### 规则')
  expect(calls[0][0].content).toContain('保留专业名词完整性')
  expect(calls[0][0].content).toContain('中英文互补')
  expect(calls[0][0].content).toContain('### 输出格式')
})

test('planner prompt requires source-aware best-effort coverage', async () => {
  const calls = []
  const planner = createPlannerAgent({
    sourceCatalog: createSourceCatalog(),
    model: createCapturingModelStub(
      {
        focusTopic: 'AI芯片与算力',
        keywords: ['AI芯片 最新新闻', 'AI chip arXiv', 'AI芯片 最近视频'],
        sourcePlans: [
          {
            sourceKey: 'arxiv.search',
            keywords: ['AI chip arXiv'],
            discoveryLimit: 5,
          },
        ],
      },
      calls
    ),
  })

  await planner.plan({
    query: '最近AI芯片和算力领域有哪些新闻、论文和视频',
    feedback: null,
    attempt: 1,
  })

  expect(calls).toHaveLength(1)
  expect(calls[0][0].content).toContain('best-effort')
  expect(calls[0][0].content).toContain('不要因为缺少完美来源就放弃某个维度')
  expect(calls[0][1].content).toContain('"availableSources"')
  expect(calls[0][1].content).toContain('"arxiv.search"')
})

test('planner structured output schema is compatible with OpenAI strict response formats', async () => {
  const calls = []
  const planner = createPlannerAgent({
    sourceCatalog: createSourceCatalog(),
    model: createStrictSchemaCheckingModelStub(
      {
        focusTopic: 'AI Agent',
        languages: ['zh', 'en'],
        aspects: [
          {
            id: 'articles',
            label: '文章',
            contentTypes: ['article'],
            freshness: 'recent',
            keywords: ['AI Agent 文章'],
          },
        ],
      },
      calls
    ),
  })

  const plan = await planner.plan({
    query: 'AI Agent 文章',
    feedback: null,
    attempt: 1,
  })

  expect(calls).toHaveLength(1)
  expect(calls[0].config).toEqual(expect.objectContaining({ method: 'jsonMode' }))
  expect(plan.focusTopic).toBe('AI Agent')
})

test('planner parses jsonMode AIMessage content blocks', async () => {
  const calls = []
  const planner = createPlannerAgent({
    sourceCatalog: createSourceCatalog(),
    model: createContentBlockMessageModelStub(
      {
        focusTopic: 'AI Agent',
        languages: ['zh'],
        aspects: [
          {
            id: 'articles',
            label: '文章',
            contentTypes: ['article'],
            freshness: 'recent',
            keywords: ['AI Agent 文章'],
          },
        ],
      },
      calls
    ),
  })

  const plan = await planner.plan({
    query: 'AI Agent 文章',
    feedback: null,
    attempt: 1,
  })

  expect(calls[0].config).toEqual(expect.objectContaining({ method: 'jsonMode' }))
  expect(plan.focusTopic).toBe('AI Agent')
  expect(plan.intentPlan.aspects[0]).toEqual(
    expect.objectContaining({
      id: 'articles',
      keywords: ['AI Agent 文章'],
    })
  )
})

test('planner prompt uses 80 as the default target item count', async () => {
  const calls = []
  const planner = createPlannerAgent({
    sourceCatalog: createSourceCatalog(),
    model: createCapturingModelStub(
      {
        focusTopic: 'AI Agent',
        languages: ['zh'],
        aspects: [
          {
            id: 'articles',
            label: '文章',
            contentTypes: ['article'],
            freshness: 'recent',
            keywords: ['AI Agent 文章'],
          },
        ],
      },
      calls
    ),
  })

  await planner.plan({
    query: 'AI Agent 文章',
    feedback: null,
    attempt: 1,
  })

  expect(JSON.parse(calls[0][1].content).targetItemCount).toBe(80)
})

test('planner prompt turns evaluator feedback into explicit rewrite guidance', async () => {
  const calls = []
  const planner = createPlannerAgent({
    sourceCatalog: createSourceCatalog(),
    model: createCapturingModelStub(
      {
        focusTopic: 'AI Agent',
        keywords: ['AI Agent 热门产品', 'AI Agent 文章', 'AI Agent 讨论'],
        sourcePlans: [
          {
            sourceKey: '36kr.search',
            keywords: ['AI Agent 热门产品', 'AI Agent 文章'],
            discoveryLimit: 8,
          },
        ],
      },
      calls
    ),
  })

  await planner.plan({
    query: '最近 AI Agent 方向有哪些热门产品、文章和讨论',
    feedback: {
      isMatch: false,
      score: 0.42,
      problems: ['关键词过于分散', '缺少讨论导向词'],
      keywordAdvice: ['围绕 AI Agent 生成组合短语', '加入 AI Agent 讨论'],
      sourceAdvice: ['补充 weibo.search'],
      retryReason: '搜索计划没有覆盖讨论需求',
    },
    attempt: 2,
  })

  expect(calls).toHaveLength(1)
  expect(calls[0][1].content).toContain('必须优先解决以下评估问题')
  expect(calls[0][1].content).toContain('关键词过于分散')
  expect(calls[0][1].content).toContain('加入 AI Agent 讨论')
  expect(calls[0][1].content).toContain('补充 weibo.search')
  expect(calls[0][1].content).toContain('搜索计划没有覆盖讨论需求')
})

test('planner uses llm only for intent keywords and assembles sources deterministically', async () => {
  const calls = []
  const planner = createPlannerAgent({
    sourceCatalog: createSourceCatalog(),
    model: createCapturingModelStub(
      {
        focusTopic: 'AI Agent',
        languages: ['zh', 'en'],
        aspects: [
          {
            id: 'products',
            label: '热门产品',
            contentTypes: ['product'],
            freshness: 'recent',
            keywords: ['AI agent products', 'AI agent launches'],
          },
          {
            id: 'articles',
            label: '近期热门文章',
            contentTypes: ['article'],
            freshness: 'recent',
            keywords: ['AI agent articles'],
          },
        ],
      },
      calls
    ),
  })

  const plan = await planner.plan({
    query: '最近 AI Agent 方向有哪些热门产品和文章',
    feedback: null,
    attempt: 1,
  })

  expect(calls).toHaveLength(1)
  expect(plan.intentPlan.aspects).toHaveLength(2)
  expect(plan.sourcePlans).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        aspectId: 'products',
        sourceKey: 'producthunt.posts',
        keywords: expect.arrayContaining(['AI agent products']),
      }),
      expect.objectContaining({
        aspectId: 'articles',
        sourceKey: 'google-news.search',
        keywords: expect.arrayContaining(['AI agent articles']),
      }),
    ])
  )
})

test('planner reroutes sources without calling llm for source-only retry feedback', async () => {
  const planner = createPlannerAgent({
    sourceCatalog: createSourceCatalog(),
    model: createFailingModelStub(),
  })
  const previousPlan = {
    focusTopic: 'AI Agent',
    keywords: ['AI agent articles'],
    intentPlan: {
      focusTopic: 'AI Agent',
      aspects: [
        {
          id: 'articles',
          label: '近期热门文章',
          contentTypes: ['article'],
          keywords: ['AI agent articles'],
        },
      ],
    },
    sourcePlans: [
      {
        aspectId: 'articles',
        sourceKey: 'google-news.search',
        keywords: ['AI agent articles'],
        discoveryLimit: 10,
      },
    ],
  }

  const plan = await planner.plan({
    query: '最近 AI Agent 方向有哪些热门文章',
    feedback: {
      decision: 'revise',
      retryTargets: [
        {
          type: 'source',
          aspectId: 'articles',
          advice: ['medium.search', 'substack.search'],
        },
      ],
    },
    previousPlan,
    attempt: 2,
  })

  expect(plan.intentPlan).toEqual(previousPlan.intentPlan)
  expect(plan.sourcePlans).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        aspectId: 'articles',
        sourceKey: 'medium.search',
        keywords: ['AI agent articles'],
      }),
      expect.objectContaining({
        aspectId: 'articles',
        sourceKey: 'substack.search',
        keywords: ['AI agent articles'],
      }),
    ])
  )
})

test('planner times out when model invocation does not return', async () => {
  const planner = createPlannerAgent({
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
    planner.plan({
      query: '最近 AI Agent 方向有哪些热门产品、文章和讨论',
      feedback: null,
      attempt: 1,
    }),
    new Promise((resolve) => {
      setTimeout(() => resolve('timed_out_waiting_for_agent'), 30)
    }),
  ]).catch((error) => error)

  expect(outcome).toBeInstanceOf(Error)
  expect(outcome.code).toBe('PLANNER_TIMEOUT')
})
