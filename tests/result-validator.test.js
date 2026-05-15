import { expect, test } from 'bun:test'
import { AIMessage } from '@langchain/core/messages'
import { createResultValidatorAgent } from '../src/agents/result-validator.js'
import { createSourceCatalog } from '../src/lib/source-catalog.js'

function createCapturingModelStub(response, calls) {
  return {
    withStructuredOutput(schema, config) {
      calls.push({ type: 'schema', schema, config })
      return {
        async invoke(messages) {
          calls.push({ type: 'invoke', messages })
          return response
        },
      }
    },
  }
}

function createContentBlockMessageModelStub(response, calls) {
  return {
    withStructuredOutput(schema, config) {
      calls.push({ type: 'schema', schema, config })
      return {
        async invoke(messages) {
          calls.push({ type: 'invoke', messages })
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

test('result validator short-circuits weak retained items before invoking the llm', async () => {
  const calls = []
  const validator = createResultValidatorAgent({
    sourceCatalog: createSourceCatalog(),
    model: createCapturingModelStub(
      {
        isSatisfied: true,
        satisfactionScore: 0.9,
        coverageScore: 0.9,
        missingAspects: [],
        sourceGaps: [],
        retryKeywords: [],
        retrySourceAdvice: [],
        retryReason: '',
        decision: 'accept',
      },
      calls
    ),
  })

  const result = await validator.validate({
    query: '2026 年 AI Agent 行业资讯与产品发布',
    plan: {
      focusTopic: 'AI Agent',
      keywords: ['AI Agent 行业资讯', 'AI Agent 产品发布'],
      sourcePlans: [
        {
          sourceKey: '36kr.search',
          keywords: ['AI Agent 行业资讯', 'AI Agent 产品发布'],
          discoveryLimit: 5,
        },
      ],
    },
    items: [
      {
        source: '36kr',
        sourceKey: '36kr.search',
        title: '只有标题，没有正文',
        url: 'https://36kr.com/p/1',
        detailStatus: 'missing',
      },
    ],
    attempt: 1,
    taskId: 'task_validation_rules',
    requestId: 'req_validation_rules',
  })

  expect(result).toEqual(
    expect.objectContaining({
      isSatisfied: false,
      decision: 'retry',
      validatorStage: 'rules',
      attempt: 1,
      missingAspects: expect.arrayContaining(['有效正文不足']),
      retryKeywords: ['AI Agent 行业资讯', 'AI Agent 产品发布'],
    })
  )
  expect(calls).toEqual([])
})

test('result validator passes query plan items and availableSources into the llm prompt', async () => {
  const calls = []
  const validator = createResultValidatorAgent({
    sourceCatalog: createSourceCatalog(),
    model: createCapturingModelStub(
      {
        isSatisfied: true,
        satisfactionScore: 0.94,
        coverageScore: 0.9,
        missingAspects: [],
        sourceGaps: [],
        retryKeywords: [],
        retrySourceAdvice: [],
        retryReason: '',
        decision: 'accept',
      },
      calls
    ),
  })

  const result = await validator.validate({
    query: '最近 AI Agent 方向有哪些行业资讯和产品发布',
    plan: {
      focusTopic: 'AI Agent',
      keywords: ['AI Agent 行业资讯', 'AI Agent 产品发布'],
      sourcePlans: [
        {
          sourceKey: '36kr.search',
          keywords: ['AI Agent 行业资讯', 'AI Agent 产品发布'],
          discoveryLimit: 5,
        },
      ],
    },
    items: [
      {
        source: '36kr',
        sourceKey: '36kr.search',
        title: 'AI Agent 行业落地加速',
        url: 'https://36kr.com/p/2',
        detailStatus: 'succeeded',
        articleContent: '行业落地正文',
      },
      {
        source: '知乎',
        sourceKey: 'zhihu.search',
        title: 'AI Agent 产品观察',
        url: 'https://www.zhihu.com/question/1',
        detailStatus: 'succeeded',
        articleContent: '产品观察正文',
      },
    ],
    attempt: 2,
    taskId: 'task_validation_llm',
    requestId: 'req_validation_llm',
  })

  const invokeCall = calls.find((call) => call.type === 'invoke')

  expect(result.decision).toBe('accept')
  expect(result.validatorStage).toBe('llm')
  expect(invokeCall.messages[1].content).toContain('"query"')
  expect(invokeCall.messages[1].content).toContain('"plan"')
  expect(invokeCall.messages[1].content).toContain('"items"')
  expect(invokeCall.messages[1].content).toContain('"availableSources"')
  expect(invokeCall.messages[1].content).toContain('"task_validation_llm"')
  expect(invokeCall.messages[0].content).toContain('不要进行新的网页搜索')
  expect(invokeCall.messages[0].content).not.toContain('证据')
})

test('result validator wraps invocation failures with a stable error code', async () => {
  const validator = createResultValidatorAgent({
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
    await validator.validate({
      query: 'AI Agent 行业资讯',
      plan: {
        focusTopic: 'AI Agent',
        keywords: ['AI Agent 行业资讯'],
        sourcePlans: [
          {
            sourceKey: '36kr.search',
            keywords: ['AI Agent 行业资讯'],
            discoveryLimit: 5,
          },
        ],
      },
      items: [
        {
          source: '36kr',
          sourceKey: '36kr.search',
          title: 'AI Agent 行业落地加速',
          url: 'https://36kr.com/p/2',
          articleContent: '行业落地正文',
        },
        {
          source: 'zhihu',
          sourceKey: 'zhihu.search',
          title: 'AI Agent 产品观察',
          url: 'https://www.zhihu.com/question/1',
          articleContent: '产品观察正文',
        },
      ],
    })
  } catch (caught) {
    error = caught
  }

  expect(error).toBeTruthy()
  expect(error.code).toBe('RESULT_VALIDATOR_INVOCATION_FAILED')
})

test('result validator bounds item count and content preview size in the llm prompt', async () => {
  const calls = []
  const validator = createResultValidatorAgent({
    sourceCatalog: createSourceCatalog(),
    model: createCapturingModelStub(
      {
        isSatisfied: true,
        satisfactionScore: 0.9,
        coverageScore: 0.85,
        missingAspects: [],
        sourceGaps: [],
        retryKeywords: [],
        retrySourceAdvice: [],
        retryReason: '',
        decision: 'accept',
      },
      calls
    ),
  })

  await validator.validate({
    query: 'AI Agent 行业资讯',
    plan: {
      focusTopic: 'AI Agent',
      keywords: ['AI Agent 行业资讯'],
      sourcePlans: [
        {
          sourceKey: '36kr.search',
          keywords: ['AI Agent 行业资讯'],
          discoveryLimit: 20,
        },
      ],
    },
    items: Array.from({ length: 12 }, (_, index) => ({
      source: '36kr',
      sourceKey: '36kr.search',
      title: `文章 ${index + 1}`,
      url: `https://36kr.com/p/${index + 1}`,
      articleContent: `正文 ${index + 1} `.repeat(200),
      detailStatus: 'succeeded',
    })),
  })

  const invokeCall = calls.find((call) => call.type === 'invoke')
  const payload = JSON.parse(invokeCall.messages[1].content)

  expect(payload.items).toHaveLength(8)
  expect(payload.items.every((item) => item.contentPreview.length <= 320)).toBe(true)
  expect(payload.itemSelection).toEqual({
    totalItemCount: 12,
    includedItemCount: 8,
    maxContentPreviewChars: 320,
  })
})

test('result validator uses an evidence package when provided', async () => {
  const calls = []
  const validator = createResultValidatorAgent({
    sourceCatalog: createSourceCatalog(),
    model: createCapturingModelStub(
      {
        isSatisfied: false,
        satisfactionScore: 0.58,
        coverageScore: 0.5,
        missingAspects: ['AI Agent 产品发布'],
        sourceGaps: ['产品发布证据不足'],
        retryKeywords: ['AI Agent 新产品发布'],
        retrySourceAdvice: ['36kr.search'],
        retryReason: '产品发布维度证据不足',
        decision: 'retry',
      },
      calls
    ),
  })

  await validator.validate({
    query: 'AI Agent 行业资讯和产品发布',
    plan: {
      focusTopic: 'AI Agent',
      keywords: ['AI Agent 行业资讯', 'AI Agent 产品发布'],
      sourcePlans: [],
    },
    items: Array.from({ length: 20 }, (_, index) => ({
      itemId: `item_${index + 1}`,
      source: '36kr',
      sourceKey: '36kr.search',
      title: `文章 ${index + 1}`,
      url: `https://36kr.com/p/${index + 1}`,
      detailStatus: 'succeeded',
      articleContent: `正文 ${index + 1} `.repeat(200),
    })),
    evidencePackage: {
      roundStats: {
        acceptedItemCount: 20,
        rejectedItemCount: 4,
        crawlErrorCount: 1,
        sourceCounts: { '36kr.search': 20 },
      },
      coverageMatrix: [
        {
          aspect: 'AI Agent 行业资讯',
          matchedItemCount: 18,
          representativeItemIds: ['item_1', 'item_2'],
        },
        {
          aspect: 'AI Agent 产品发布',
          matchedItemCount: 2,
          representativeItemIds: ['item_3'],
        },
      ],
      representativeItems: [
        {
          itemId: 'item_1',
          title: 'AI Agent 行业资讯',
          sourceKey: '36kr.search',
          contentPreview: '行业资讯正文',
        },
      ],
      knownGaps: [],
    },
  })

  const invokeCall = calls.find((call) => call.type === 'invoke')
  const payload = JSON.parse(invokeCall.messages[1].content)

  expect(payload.evidencePackage.roundStats.acceptedItemCount).toBe(20)
  expect(payload.items).toBeUndefined()
  expect(calls.find((call) => call.type === 'schema').config).toEqual({
    method: 'jsonMode',
    includeRaw: true,
  })
  expect(invokeCall.messages[0].content).toContain('evidence package')
  expect(invokeCall.messages[0].content).toContain('不要进行新的网页搜索')
  expect(invokeCall.messages[0].content).toContain('isSatisfied')
  expect(invokeCall.messages[0].content).toContain('satisfactionScore')
  expect(invokeCall.messages[0].content).toContain('coverageScore')
})

test('result validator parses jsonMode AIMessage content blocks', async () => {
  const calls = []
  const validator = createResultValidatorAgent({
    sourceCatalog: createSourceCatalog(),
    model: createContentBlockMessageModelStub(
      {
        isSatisfied: true,
        satisfactionScore: 0.91,
        coverageScore: 0.88,
        missingAspects: [],
        sourceGaps: [],
        retryKeywords: [],
        retrySourceAdvice: [],
        retryReason: '',
        decision: 'accept',
      },
      calls
    ),
  })

  const result = await validator.validate({
    query: 'AI Agent 行业资讯',
    plan: {
      focusTopic: 'AI Agent',
      keywords: ['AI Agent 行业资讯'],
      sourcePlans: [
        {
          sourceKey: '36kr.search',
          keywords: ['AI Agent 行业资讯'],
          discoveryLimit: 5,
        },
      ],
    },
    items: [
      {
        source: '36kr',
        sourceKey: '36kr.search',
        title: 'AI Agent 行业落地加速',
        url: 'https://36kr.com/p/2',
        detailStatus: 'succeeded',
        articleContent: '行业落地正文',
      },
      {
        source: '知乎',
        sourceKey: 'zhihu.search',
        title: 'AI Agent 产品观察',
        url: 'https://www.zhihu.com/question/1',
        detailStatus: 'succeeded',
        articleContent: '产品观察正文',
      },
    ],
  })

  expect(calls.find((call) => call.type === 'schema').config).toEqual(
    expect.objectContaining({ method: 'jsonMode' })
  )
  expect(result).toEqual(
    expect.objectContaining({
      isSatisfied: true,
      decision: 'accept',
      validatorStage: 'llm',
    })
  )
})

test('result validator short-circuits evidence packages with known coverage gaps', async () => {
  const calls = []
  const validator = createResultValidatorAgent({
    sourceCatalog: createSourceCatalog(),
    model: createCapturingModelStub(
      {
        isSatisfied: true,
        satisfactionScore: 0.9,
        coverageScore: 0.9,
        missingAspects: [],
        sourceGaps: [],
        retryKeywords: [],
        retrySourceAdvice: [],
        retryReason: '',
        decision: 'accept',
      },
      calls
    ),
  })

  const result = await validator.validate({
    query: '最近 AI Agent 方向有哪些热门产品、文章和讨论',
    plan: {
      focusTopic: 'AI Agent',
      keywords: ['AI Agent 热门产品', 'AI Agent 最新文章', 'AI Agent 热门讨论'],
      sourcePlans: [],
    },
    items: [
      {
        itemId: 'item_1',
        source: 'hackernews',
        sourceKey: 'hackernews.search',
        title: 'Hacker News AI agents',
        url: 'https://news.ycombinator.com/item?id=1',
        detailStatus: 'succeeded',
        articleContent: 'Hacker News AI agents discussion content',
      },
      {
        itemId: 'item_2',
        source: 'reddit',
        sourceKey: 'reddit.search',
        title: 'Reddit AI agents',
        url: 'https://www.reddit.com/r/AI_Agents/post/1',
        detailStatus: 'succeeded',
        articleContent: 'Reddit AI agents discussion content',
      },
    ],
    evidencePackage: {
      roundStats: {
        acceptedItemCount: 2,
        rejectedItemCount: 4,
        crawlErrorCount: 3,
        sourceCounts: {
          'hackernews.search': 1,
          'reddit.search': 1,
        },
      },
      coverageMatrix: [
        {
          aspect: 'AI Agent 热门产品',
          matchedItemCount: 0,
          representativeItemIds: [],
        },
        {
          aspect: 'AI Agent 最新文章',
          matchedItemCount: 0,
          representativeItemIds: [],
        },
        {
          aspect: 'AI Agent 热门讨论',
          matchedItemCount: 2,
          representativeItemIds: ['item_1', 'item_2'],
        },
      ],
      representativeItems: [
        {
          itemId: 'item_1',
          title: 'Hacker News AI agents',
          sourceKey: 'hackernews.search',
          contentPreview: 'Hacker News AI agents discussion content',
        },
      ],
      knownGaps: [
        'AI Agent 热门产品 缺少有效证据',
        'AI Agent 最新文章 缺少有效证据',
      ],
    },
    attempt: 1,
    taskId: 'task_evidence_gaps',
    requestId: 'req_evidence_gaps',
  })

  expect(result).toEqual(
    expect.objectContaining({
      isSatisfied: false,
      decision: 'retry',
      validatorStage: 'evidence_rules',
      attempt: 1,
      missingAspects: [
        'AI Agent 热门产品 缺少有效证据',
        'AI Agent 最新文章 缺少有效证据',
      ],
      retryKeywords: ['AI Agent 热门产品', 'AI Agent 最新文章'],
    })
  )
  expect(calls).toEqual([])
})
