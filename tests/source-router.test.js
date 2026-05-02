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
