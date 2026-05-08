import { expect, test } from 'bun:test'
import { evaluateItemQuality } from '../src/lib/item-quality-gate.js'

const plan = {
  focusTopic: 'AI Agent',
  keywords: ['AI Agent 行业资讯', 'AI Agent 产品发布'],
  sourcePlans: [
    {
      sourceKey: '36kr.search',
      keywords: ['AI Agent 行业资讯', 'AI Agent 产品发布'],
      discoveryLimit: 5,
    },
  ],
}

test('item quality gate accepts useful detail content and reports matched keywords', () => {
  const result = evaluateItemQuality({
    query: 'AI Agent 行业资讯和产品发布',
    plan,
    item: {
      itemId: 'item_accept',
      source: '36kr',
      sourceKey: '36kr.search',
      title: 'AI Agent 产品发布进入密集期',
      url: 'https://36kr.com/p/1',
      detailStatus: 'succeeded',
      articleContent: '这是一篇关于 AI Agent 行业资讯和产品发布的正文，包含落地案例和融资进展。',
    },
    seenUrls: new Set(),
  })

  expect(result).toEqual(
    expect.objectContaining({
      decision: 'accept',
      accepted: true,
      score: expect.any(Number),
      matchedKeywords: expect.arrayContaining(['AI Agent 行业资讯', 'AI Agent 产品发布']),
      reasons: [],
    })
  )
})

test('item quality gate rejects missing primary content', () => {
  const result = evaluateItemQuality({
    query: 'AI Agent 行业资讯',
    plan,
    item: {
      itemId: 'item_missing',
      source: 'weibo',
      sourceKey: 'weibo.search',
      title: '只有标题',
      url: 'https://weibo.com/1',
      detailStatus: 'missing',
      articleContent: null,
      transcript: null,
    },
    seenUrls: new Set(),
  })

  expect(result).toEqual(
    expect.objectContaining({
      decision: 'reject',
      accepted: false,
      reasons: expect.arrayContaining(['PRIMARY_CONTENT_MISSING']),
    })
  )
})

test('item quality gate rejects duplicate urls', () => {
  const result = evaluateItemQuality({
    query: 'AI Agent 行业资讯',
    plan,
    item: {
      itemId: 'item_duplicate',
      source: '36kr',
      sourceKey: '36kr.search',
      title: 'AI Agent 行业资讯',
      url: 'https://36kr.com/p/duplicate',
      detailStatus: 'succeeded',
      articleContent: 'AI Agent 行业资讯 正文内容足够长',
    },
    seenUrls: new Set(['https://36kr.com/p/duplicate']),
  })

  expect(result).toEqual(
    expect.objectContaining({
      decision: 'reject',
      accepted: false,
      reasons: expect.arrayContaining(['DUPLICATE_URL']),
    })
  )
})

test('item quality gate accepts mixed-language synonyms for topic and facet', () => {
  const result = evaluateItemQuality({
    query: 'AI Agent 行业资讯',
    plan,
    item: {
      itemId: 'item_synonym',
      source: '36kr',
      sourceKey: '36kr.search',
      title: '智能体行业动态持续升温',
      url: 'https://36kr.com/p/synonym',
      detailStatus: 'succeeded',
      articleContent: '多家公司正在推进 AI智能体 应用落地，行业动态显示企业服务场景需求增长。',
    },
    seenUrls: new Set(),
  })

  expect(result).toEqual(
    expect.objectContaining({
      decision: 'accept',
      accepted: true,
      reasons: [],
      matchedKeywords: expect.arrayContaining(['AI Agent 行业资讯']),
    })
  )
})

test('item quality gate accepts core topic with one requested facet', () => {
  const broadPlan = {
    focusTopic: 'AI Agent',
    keywords: [
      'AI Agent 融资动态',
      'AI Agent 产品发布',
      'AI Agent 开源项目',
      'AI Agent 市场数据',
    ],
    sourcePlans: [
      {
        sourceKey: '36kr.search',
        keywords: [
          'AI Agent 技术突破',
          'AI Agent 创业公司',
          'AI Agent 商业化',
          'AI Agent 监管政策',
        ],
        discoveryLimit: 10,
      },
    ],
  }

  const result = evaluateItemQuality({
    query: 'AI Agent',
    plan: broadPlan,
    item: {
      itemId: 'item_partial_facet',
      source: '36kr',
      sourceKey: '36kr.search',
      title: 'AI Agent 融资动态更新',
      url: 'https://36kr.com/p/partial-facet',
      detailStatus: 'succeeded',
      articleContent: 'AI Agent 公司完成新一轮融资，资金将用于企业级智能体产品研发。',
    },
    seenUrls: new Set(),
  })

  expect(result).toEqual(
    expect.objectContaining({
      decision: 'accept',
      accepted: true,
      reasons: [],
      matchedKeywords: expect.arrayContaining(['AI Agent', 'AI Agent 融资动态']),
    })
  )
})

test('item quality gate accepts Chinese composite AI agent search market matches', () => {
  const searchMarketPlan = {
    focusTopic: 'AI Agent 搜索产品市场动态',
    keywords: [
      'AI Agent 搜索产品 最新发布',
      'AI Agent 搜索工具 新品上线',
      'AI agent search products latest launches',
      'AI agent search startup market growth competition',
    ],
    sourcePlans: [
      {
        sourceKey: '36kr.search',
        keywords: [
          'AI Agent 搜索产品 最新发布',
          'AI Agent 搜索工具 新品上线',
          'AI agent search products latest launches',
        ],
        discoveryLimit: 10,
      },
    ],
  }

  const result = evaluateItemQuality({
    query: '调研最近 AI Agent 搜索产品的市场动态',
    plan: searchMarketPlan,
    item: {
      itemId: 'item_search_market',
      source: '36kr',
      sourceKey: '36kr.search',
      contentType: 'article',
      title: 'Websearch.Plus：瞄准AI Agent的亿万级搜索市场，打造超高性价比搜索工具',
      url: 'https://36kr.com/p/3391373618039168',
      detailStatus: 'succeeded',
      articleContent:
        'Websearch.Plus 面向 AI Agent 搜索工具市场，提供多平台搜索和数据抓取能力。该产品定位搜索产品市场，关注智能体检索、搜索引擎、企业级工具和商业化增长。',
    },
    seenUrls: new Set(),
  })

  expect(result).toEqual(
    expect.objectContaining({
      decision: 'accept',
      accepted: true,
      reasons: [],
      matchedKeywords: expect.arrayContaining([
        'AI Agent 搜索产品市场动态',
        'AI Agent 搜索产品 最新发布',
      ]),
    })
  )
  expect(result.score).toBeGreaterThanOrEqual(0.25)
})

test('item quality gate accepts substantive discussion posts with core topic match', () => {
  const discussionPlan = {
    focusTopic: 'AI Agent',
    keywords: [
      'AI Agent 最新热门讨论',
      'AI Agent 社区讨论 最近',
      'AI Agent trending discussions',
      'AI Agent community threads recent',
      'AI Agent build in public showcase',
    ],
    sourcePlans: [
      {
        aspectId: 'discussions',
        sourceKey: 'twitter.search',
        keywords: [
          'AI Agent 最新热门讨论',
          'AI Agent 社区讨论 最近',
          'AI Agent trending discussions',
          'AI Agent community threads recent',
          'AI Agent build in public showcase',
        ],
        discoveryLimit: 10,
      },
    ],
  }

  const result = evaluateItemQuality({
    query: '最近 AI Agent 方向有哪些热门产品、文章和讨论？',
    plan: discussionPlan,
    item: {
      itemId: 'item_twitter_discussion',
      source: 'twitter',
      sourceKey: 'twitter.search',
      contentType: 'post',
      title: 'OpenAI 今天发了 workspace agents',
      url: 'https://x.com/i/status/2047238190977691964',
      detailStatus: 'succeeded',
      articleContent:
        'OpenAI 今天发了 workspace agents。它能在云端持续跑任务，能接工具和数据，能在 ChatGPT 和 Slack 里协作，还带权限、审批、分析和共享机制。',
    },
    seenUrls: new Set(),
  })

  expect(result).toEqual(
    expect.objectContaining({
      decision: 'accept',
      accepted: true,
      reasons: [],
      matchedKeywords: expect.arrayContaining(['AI Agent']),
    })
  )
  expect(result.score).toBeGreaterThanOrEqual(0.25)
})

test('item quality gate accepts low-relevance article content with a quality flag', () => {
  const broadPlan = {
    focusTopic: 'AI Agent',
    keywords: [
      'AI Agent 融资动态',
      'AI Agent 产品发布',
    ],
    sourcePlans: [],
  }
  const result = evaluateItemQuality({
    query: 'AI Agent',
    plan: broadPlan,
    item: {
      itemId: 'item_generic_core_only',
      source: '36kr',
      sourceKey: '36kr.search',
      contentType: 'article',
      title: 'AI Agent 应用观察',
      url: 'https://36kr.com/p/generic-core-only',
      detailStatus: 'succeeded',
      articleContent: '这篇文章泛泛讨论 AI Agent 的应用背景和技术概念，只提供定义、场景和基础观点。',
    },
    seenUrls: new Set(),
  })

  expect(result).toEqual(
    expect.objectContaining({
      decision: 'accept',
      accepted: true,
      reasons: [],
      qualityFlags: expect.arrayContaining(['LOW_RELEVANCE']),
    })
  )
  expect(result.score).toBeLessThan(0.4)
})

test('item quality gate accepts near-miss content with a low-relevance flag', () => {
  const result = evaluateItemQuality({
    query: 'AI Agent 行业资讯',
    plan,
    item: {
      itemId: 'item_near_miss_agent',
      source: '36kr',
      sourceKey: '36kr.search',
      title: '房产 agent 行业动态更新',
      url: 'https://36kr.com/p/near-miss-agent',
      detailStatus: 'succeeded',
      articleContent: '房产 agent 行业动态显示，中介服务平台正在扩大线下门店覆盖。',
    },
    seenUrls: new Set(),
  })

  expect(result).toEqual(
    expect.objectContaining({
      decision: 'accept',
      accepted: true,
      reasons: [],
      qualityFlags: expect.arrayContaining(['LOW_RELEVANCE']),
    })
  )
})

test('item quality gate accepts low relevance content with a low-relevance flag', () => {
  const result = evaluateItemQuality({
    query: 'AI Agent 行业资讯',
    plan,
    item: {
      itemId: 'item_irrelevant',
      source: '36kr',
      sourceKey: '36kr.search',
      title: '新能源汽车供应链动态',
      url: 'https://36kr.com/p/irrelevant',
      detailStatus: 'succeeded',
      articleContent: '本文讨论新能源汽车供应链、动力电池和充电桩市场。',
    },
    seenUrls: new Set(),
  })

  expect(result).toEqual(
    expect.objectContaining({
      decision: 'accept',
      accepted: true,
      reasons: [],
      qualityFlags: expect.arrayContaining(['LOW_RELEVANCE']),
    })
  )
})

test('item quality gate accepts search-only content when it has a snippet and url', () => {
  const result = evaluateItemQuality({
    query: 'AI Agent 行业资讯',
    plan,
    item: {
      itemId: 'item_search_only',
      source: 'google-news',
      sourceKey: 'google-news.search',
      title: 'AI Agent 行业资讯快讯',
      url: 'https://example.com/search-only',
      detailStatus: 'search_only',
      snippet: 'AI Agent 行业资讯 搜索摘要，可用于后续人工查看。',
      articleContent: null,
      transcript: null,
    },
    seenUrls: new Set(),
  })

  expect(result).toEqual(
    expect.objectContaining({
      decision: 'accept',
      accepted: true,
      reasons: [],
    })
  )
})
