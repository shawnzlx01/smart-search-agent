import { expect, test } from 'bun:test'
import { assembleSearchPlan } from '../src/lib/plan-assembler.js'
import { createSourceCatalog } from '../src/lib/source-catalog.js'

test('plan assembler produces sourcePlans compatible with source catalog discovery commands', () => {
  const sourceCatalog = createSourceCatalog()
  const plan = assembleSearchPlan({
    intentPlan: {
      focusTopic: 'AI Agent',
      languages: ['zh', 'en'],
      aspects: [
        {
          id: 'products',
          label: '热门产品',
          contentTypes: ['product'],
          keywords: ['AI agent products', 'AI agent launches'],
        },
        {
          id: 'articles',
          label: '近期热门文章',
          contentTypes: ['article'],
          keywords: ['AI agent articles'],
        },
      ],
    },
    sourceRoutes: {
      aspectRoutes: [
        {
          aspectId: 'products',
          sourceKeys: ['producthunt.posts'],
          keywords: ['AI agent products', 'AI agent launches'],
        },
        {
          aspectId: 'articles',
          sourceKeys: ['google-news.search', '36kr.search'],
          keywords: ['AI agent articles'],
        },
      ],
    },
    discoveryLimit: 12,
  })

  expect(plan.focusTopic).toBe('AI Agent')
  expect(plan.keywords).toEqual([
    'AI agent products',
    'AI agent launches',
    'AI agent articles',
  ])
  expect(plan.sourcePlans).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        aspectId: 'products',
        sourceKey: 'producthunt.posts',
        keywords: ['AI agent products', 'AI agent launches'],
        discoveryLimit: 12,
      }),
      expect.objectContaining({
        aspectId: 'articles',
        sourceKey: 'google-news.search',
        keywords: ['AI agent articles'],
        discoveryLimit: 12,
      }),
    ])
  )
  expect(sourceCatalog.buildDiscoveryCommands(plan).length).toBeGreaterThan(0)
})
