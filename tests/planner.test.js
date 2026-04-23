import { expect, test } from 'bun:test'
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
