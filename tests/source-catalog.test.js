import { expect, test } from 'bun:test'
import { createSourceCatalog } from '../src/lib/source-catalog.js'

test('source catalog exposes arxiv as an academic discovery source', () => {
  const sourceCatalog = createSourceCatalog()

  expect(sourceCatalog.listDiscoverySources()).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        sourceKey: 'arxiv.search',
        source: 'arxiv',
        contentType: 'paper',
        supportsDetail: true,
      }),
    ])
  )
})

test('source catalog builds and normalizes arxiv paper results', () => {
  const sourceCatalog = createSourceCatalog()
  const discoveryCommands = sourceCatalog.buildDiscoveryCommands({
    sourcePlans: [
      {
        sourceKey: 'arxiv.search',
        keywords: ['AI chip arXiv'],
        discoveryLimit: 50,
      },
    ],
  })

  expect(discoveryCommands).toEqual([
    expect.objectContaining({
      source: 'arxiv',
      sourceKey: 'arxiv.search',
      contentType: 'paper',
      keyword: 'AI chip arXiv',
      argv: ['opencli', 'arxiv', 'search', 'AI chip arXiv', '--limit', '25', '-f', 'json'],
    }),
  ])

  const candidates = sourceCatalog.parseDiscoveryOutput({
    ...discoveryCommands[0],
    commandId: 'cmd_arxiv_discovery',
    stdout: JSON.stringify([
      {
        id: '2407.15026',
        title: 'Benchmarking End-To-End Performance of AI-Based Chip Placement Algorithms',
        authors: 'Zhihai Wang, Zijie Geng, Zhaojie Tu',
        published: '2024-07-03',
        url: 'https://arxiv.org/abs/2407.15026',
      },
    ]),
  })

  expect(candidates).toEqual([
    expect.objectContaining({
      source: 'arxiv',
      sourceKey: 'arxiv.search',
      contentType: 'paper',
      title: 'Benchmarking End-To-End Performance of AI-Based Chip Placement Algorithms',
      url: 'https://arxiv.org/abs/2407.15026',
      snippet: 'Zhihai Wang, Zijie Geng, Zhaojie Tu',
      publishedAt: '2024-07-03',
      dedupeKey: 'https://arxiv.org/abs/2407.15026',
      discoveryCommandId: 'cmd_arxiv_discovery',
    }),
  ])

  const detailCommands = sourceCatalog.buildDetailCommands(candidates)

  expect(detailCommands).toEqual([
    expect.objectContaining({
      source: 'arxiv',
      sourceKey: 'arxiv.paper',
      candidateId: candidates[0].candidateId,
      targetRef: '2407.15026',
      contentType: 'paper',
      argv: ['opencli', 'arxiv', 'paper', '2407.15026', '-f', 'json'],
    }),
  ])

  const items = sourceCatalog.normalizeItems({
    taskId: 'task_arxiv',
    candidates,
    detailRuns: [
      {
        ...detailCommands[0],
        commandId: 'cmd_arxiv_detail',
        status: 'succeeded',
        stdout: JSON.stringify([
          {
            id: '2407.15026',
            title: 'Benchmarking End-To-End Performance of AI-Based Chip Placement Algorithms',
            authors: 'Zhihai Wang, Zijie Geng, Zhaojie Tu',
            abstract: 'The increasing complexity of modern very-large-scale integration design...',
            published: '2024-07-03',
            url: 'https://arxiv.org/abs/2407.15026',
          },
        ]),
      },
    ],
    createItemId: () => 'item_arxiv',
    errors: [],
  })

  expect(items).toEqual([
    expect.objectContaining({
      itemId: 'item_arxiv',
      taskId: 'task_arxiv',
      source: 'arxiv',
      sourceKey: 'arxiv.search',
      contentType: 'paper',
      title: 'Benchmarking End-To-End Performance of AI-Based Chip Placement Algorithms',
      url: 'https://arxiv.org/abs/2407.15026',
      author: 'Zhihai Wang, Zijie Geng, Zhaojie Tu',
      publishedAt: '2024-07-03',
      articleContent: 'The increasing complexity of modern very-large-scale integration design...',
      detailStatus: 'succeeded',
      detailCommandIds: ['cmd_arxiv_detail'],
    }),
  ])
})
