import { expect, test } from 'bun:test'
import { buildResultEvidencePackage } from '../src/lib/result-evidence-package.js'

const plan = {
  focusTopic: 'AI Agent',
  keywords: ['AI Agent 行业资讯', 'AI Agent 产品发布'],
  sourcePlans: [
    {
      sourceKey: '36kr.search',
      keywords: ['AI Agent 行业资讯'],
      discoveryLimit: 5,
    },
    {
      sourceKey: 'youtube.search',
      keywords: ['AI Agent 产品发布'],
      discoveryLimit: 5,
    },
  ],
}

test('evidence package summarizes accepted items, rejected decisions, and coverage', () => {
  const result = buildResultEvidencePackage({
    query: 'AI Agent 行业资讯和产品发布',
    plan,
    acceptedItems: [
      {
        itemId: 'item_1',
        source: '36kr',
        sourceKey: '36kr.search',
        contentType: 'article',
        title: 'AI Agent 行业资讯进入落地期',
        url: 'https://36kr.com/p/1',
        publishedAt: '2026-04-20',
        articleContent: 'AI Agent 行业资讯 正文 '.repeat(40),
        detailStatus: 'succeeded',
      },
      {
        itemId: 'item_2',
        source: 'youtube',
        sourceKey: 'youtube.search',
        contentType: 'video',
        title: 'AI Agent 产品发布演示',
        url: 'https://youtube.com/watch?v=1',
        transcript: 'AI Agent 产品发布 视频字幕 '.repeat(40),
        detailStatus: 'succeeded',
      },
    ],
    rejectedItems: [
      {
        itemId: 'item_3',
        title: '无正文',
        source: 'weibo',
        sourceKey: 'weibo.search',
        reasons: ['PRIMARY_CONTENT_MISSING'],
      },
    ],
    errors: [
      {
        code: 'DETAIL_COMMAND_FAILED',
        sourceKey: 'zhihu.question',
      },
    ],
  })

  expect(result.roundStats).toEqual(
    expect.objectContaining({
      acceptedItemCount: 2,
      rejectedItemCount: 1,
      crawlErrorCount: 1,
      discoveryErrorCount: 0,
      detailErrorCount: 1,
      plannerErrorCount: 0,
      validatorErrorCount: 0,
    })
  )
  expect(result.roundStats.sourceCounts).toEqual({
    '36kr.search': 1,
    'youtube.search': 1,
  })
  expect(result.coverageMatrix).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        aspect: 'AI Agent 行业资讯',
        matchedItemCount: 1,
        representativeItemIds: ['item_1'],
      }),
      expect.objectContaining({
        aspect: 'AI Agent 产品发布',
        matchedItemCount: 1,
        representativeItemIds: ['item_2'],
      }),
    ])
  )
  expect(result.representativeItems).toHaveLength(2)
  expect(result.representativeItems[0].contentPreview.length).toBeLessThanOrEqual(800)
  expect(result.knownGaps).not.toContain('AI Agent 行业资讯和产品发布 缺少有效证据')
})

test('evidence package splits discovery, detail, planner, and validator errors', () => {
  const result = buildResultEvidencePackage({
    query: 'AI Agent 行业资讯',
    plan,
    errors: [
      {
        code: 'DISCOVERY_COMMAND_FAILED',
        sourceKey: 'google.search',
        phase: 'discovery',
      },
      {
        code: 'DETAIL_COMMAND_FAILED',
        sourceKey: 'web.read',
        phase: 'detail',
      },
      {
        code: 'PLAN_EVALUATION_DEGRADED',
      },
      {
        code: 'RESULT_VALIDATOR_TIMEOUT',
      },
    ],
  })

  expect(result.roundStats).toEqual(
    expect.objectContaining({
      crawlErrorCount: 2,
      discoveryErrorCount: 1,
      detailErrorCount: 1,
      plannerErrorCount: 1,
      validatorErrorCount: 1,
    })
  )
  expect(result.roundStats.errorCodeCounts).toEqual({
    DISCOVERY_COMMAND_FAILED: 1,
    DETAIL_COMMAND_FAILED: 1,
    PLAN_EVALUATION_DEGRADED: 1,
    RESULT_VALIDATOR_TIMEOUT: 1,
  })
})

test('representative items include distinct covered aspects when the limit is tight', () => {
  const result = buildResultEvidencePackage({
    query: 'AI Agent 行业资讯和产品发布',
    plan,
    maxRepresentativeItems: 2,
    acceptedItems: [
      {
        itemId: 'industry_1',
        sourceKey: '36kr.search',
        contentType: 'article',
        title: 'AI Agent 行业资讯深度报道 1',
        publishedAt: '2026-04-21',
        articleContent: 'AI Agent 行业资讯 '.repeat(400),
        detailStatus: 'succeeded',
      },
      {
        itemId: 'industry_2',
        sourceKey: '36kr.search',
        contentType: 'article',
        title: 'AI Agent 行业资讯深度报道 2',
        publishedAt: '2026-04-20',
        articleContent: 'AI Agent 行业资讯 '.repeat(400),
        detailStatus: 'succeeded',
      },
      {
        itemId: 'product_1',
        sourceKey: 'youtube.search',
        contentType: 'video',
        title: 'AI Agent 产品发布演示',
        transcript: 'AI Agent 产品发布 视频字幕',
        detailStatus: 'succeeded',
      },
    ],
  })

  expect(result.representativeItems.map((item) => item.itemId)).toEqual(
    expect.arrayContaining(['industry_1', 'product_1'])
  )
})

test('accepted items without item ids receive stable fallback evidence ids', () => {
  const result = buildResultEvidencePackage({
    query: 'AI Agent 行业资讯',
    plan,
    acceptedItems: [
      {
        sourceKey: '36kr.search',
        contentType: 'article',
        title: 'AI Agent 行业资讯',
        articleContent: 'AI Agent 行业资讯 正文',
        detailStatus: 'succeeded',
      },
    ],
  })

  expect(result.coverageMatrix).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        aspect: 'AI Agent 行业资讯',
        representativeItemIds: ['item_1'],
      }),
    ])
  )
  expect(result.representativeItems[0].itemId).toBe('item_1')
})

test('coverage aspects dedupe by normalized value', () => {
  const result = buildResultEvidencePackage({
    query: 'ai agent',
    plan: {
      focusTopic: 'AI Agent',
      keywords: [' ai agent ', 'AI Agent  行业资讯'],
      sourcePlans: [
        {
          sourceKey: '36kr.search',
          keywords: ['AI Agent', 'AI Agent 行业资讯'],
          discoveryLimit: 5,
        },
      ],
    },
    acceptedItems: [
      {
        itemId: 'item_ai',
        sourceKey: '36kr.search',
        contentType: 'article',
        title: 'AI Agent',
        articleContent: 'AI Agent 正文',
        detailStatus: 'succeeded',
      },
    ],
  })

  expect(result.coverageMatrix.map((entry) => entry.aspect)).toEqual([
    'AI Agent',
    'AI Agent 行业资讯',
  ])
})

test('representative items prefer dedicated diverse evidence over broad evidence alone', () => {
  const result = buildResultEvidencePackage({
    query: 'AI Agent 行业资讯和产品发布',
    plan,
    maxRepresentativeItems: 2,
    acceptedItems: [
      {
        itemId: 'broad_36kr',
        sourceKey: '36kr.search',
        contentType: 'article',
        title: 'AI Agent 行业资讯和产品发布汇总',
        publishedAt: '2026-04-21',
        articleContent: 'AI Agent 行业资讯 AI Agent 产品发布 '.repeat(400),
        detailStatus: 'succeeded',
      },
      {
        itemId: 'industry_36kr',
        sourceKey: '36kr.search',
        contentType: 'article',
        title: 'AI Agent 行业资讯',
        articleContent: 'AI Agent 行业资讯 '.repeat(40),
        detailStatus: 'succeeded',
      },
      {
        itemId: 'product_youtube',
        sourceKey: 'youtube.search',
        contentType: 'video',
        title: 'AI Agent 产品发布',
        transcript: 'AI Agent 产品发布 演示',
        detailStatus: 'succeeded',
      },
    ],
  })

  expect(result.representativeItems.map((item) => item.itemId)).toEqual(
    expect.arrayContaining(['industry_36kr', 'product_youtube'])
  )
})
