import { expect, test } from 'bun:test'
import { routeSourcesForIntentPlan } from '../src/lib/source-router.js'
import { createSourceCatalog } from '../src/lib/source-catalog.js'

test('source router maps aspect content types to concrete catalog sources', () => {
  const sourceCatalog = createSourceCatalog()
  const routes = routeSourcesForIntentPlan({
    sourceCatalog,
    intentPlan: {
      focusTopic: 'AI Agent',
      aspects: [
        {
          id: 'products',
          label: '热门产品',
          contentTypes: ['product'],
          keywords: ['AI agent products'],
        },
        {
          id: 'articles',
          label: '近期热门文章',
          contentTypes: ['article'],
          keywords: ['AI agent articles'],
        },
        {
          id: 'discussions',
          label: '热门讨论',
          contentTypes: ['discussion', 'post', 'trend'],
          keywords: ['AI agent discussions'],
        },
      ],
    },
  })

  expect(routes.aspectRoutes).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        aspectId: 'products',
        sourceKeys: expect.arrayContaining(['producthunt.posts']),
      }),
      expect.objectContaining({
        aspectId: 'articles',
        sourceKeys: expect.arrayContaining(['google-news.search', '36kr.search']),
      }),
      expect.objectContaining({
        aspectId: 'discussions',
        sourceKeys: expect.arrayContaining(['reddit.search', 'zhihu.search']),
      }),
    ])
  )
})

test('source router keeps broad default routes for each content family', () => {
  const sourceCatalog = createSourceCatalog()
  const routes = routeSourcesForIntentPlan({
    sourceCatalog,
    intentPlan: {
      focusTopic: 'AI Agent',
      aspects: [
        {
          id: 'articles',
          label: '文章',
          contentTypes: ['article'],
          keywords: ['AI agent articles'],
        },
        {
          id: 'discussions',
          label: '讨论',
          contentTypes: ['discussion'],
          keywords: ['AI agent discussions'],
        },
        {
          id: 'posts',
          label: '帖子',
          contentTypes: ['post'],
          keywords: ['AI agent posts'],
        },
        {
          id: 'trends',
          label: '趋势',
          contentTypes: ['trend'],
          keywords: ['AI agent trends'],
        },
      ],
    },
  })
  const routeByAspect = Object.fromEntries(
    routes.aspectRoutes.map((route) => [route.aspectId, route.sourceKeys])
  )

  expect(routeByAspect.articles).toEqual([
    'google-news.search',
    'google.search',
    'medium.search',
    'substack.search',
    '36kr.search',
    'reuters.search',
  ])
  expect(routeByAspect.discussions).toEqual([
    'hackernews.search',
    'reddit.search',
    'zhihu.search',
    'linux-do.search',
    'v2ex.hot',
    'tieba.search',
  ])
  expect(routeByAspect.posts).toEqual([
    'twitter.search',
    'jike.search',
    'weibo.search',
    'bluesky.trending',
  ])
  expect(routeByAspect.trends).toEqual(['google-trends.daily', 'bluesky.trending'])
})

test('source router applies evaluator source advice without changing keywords', () => {
  const sourceCatalog = createSourceCatalog()
  const routes = routeSourcesForIntentPlan({
    sourceCatalog,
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
    feedback: {
      retryTargets: [
        {
          type: 'source',
          aspectId: 'articles',
          advice: ['medium.search', 'substack.search'],
        },
      ],
    },
  })

  expect(routes.aspectRoutes).toEqual([
    expect.objectContaining({
      aspectId: 'articles',
      keywords: ['AI agent articles'],
      sourceKeys: expect.arrayContaining(['medium.search', 'substack.search']),
    }),
  ])
})

test('source router scopes textual evaluator source advice to matching aspects', () => {
  const sourceCatalog = createSourceCatalog()
  const routes = routeSourcesForIntentPlan({
    sourceCatalog,
    intentPlan: {
      focusTopic: 'AI Agent 搜索产品',
      aspects: [
        {
          id: 'product',
          label: '产品',
          contentTypes: ['product'],
          keywords: ['AI agent search product launches'],
        },
        {
          id: 'article',
          label: '文章',
          contentTypes: ['article'],
          keywords: ['AI agent search market articles'],
        },
        {
          id: 'post',
          label: '帖子',
          contentTypes: ['post'],
          keywords: ['AI agent search launch posts'],
        },
        {
          id: 'trend',
          label: '趋势',
          contentTypes: ['trend'],
          keywords: ['AI agent search trend'],
        },
      ],
    },
    feedback: {
      sourceAdvice: [
        'trend 维度优先保留 google-trends.daily、bluesky.trending，弱化 36kr/Reuters 等非趋势源承接',
        'post 维度优先使用 weibo.search、twitter.search、jike.search，减少文章源混入',
        'article 维度可优先 google-news.search、36kr.search、reuters.search',
      ],
      retryTargets: [
        { type: 'source', aspectId: 'trend', advice: [] },
        { type: 'source', aspectId: 'post', advice: [] },
      ],
    },
  })
  const routeByAspect = Object.fromEntries(
    routes.aspectRoutes.map((route) => [route.aspectId, route.sourceKeys])
  )

  expect(routeByAspect.product).toEqual(
    expect.arrayContaining(['producthunt.posts', 'producthunt.today'])
  )
  expect(routeByAspect.product).not.toContain('google-news.search')
  expect(routeByAspect.product).not.toContain('twitter.search')
  expect(routeByAspect.article).toEqual(
    expect.arrayContaining(['google-news.search', '36kr.search', 'reuters.search'])
  )
  expect(routeByAspect.article).not.toContain('twitter.search')
  expect(routeByAspect.post).toEqual(
    expect.arrayContaining(['weibo.search', 'twitter.search', 'jike.search'])
  )
  expect(routeByAspect.post).not.toContain('google-news.search')
  expect(routeByAspect.trend).toEqual(
    expect.arrayContaining(['google-trends.daily', 'bluesky.trending'])
  )
  expect(routeByAspect.trend).not.toContain('twitter.search')
})
