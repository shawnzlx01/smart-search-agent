import { expect, test } from 'bun:test'
import {
  applyCrawlDataEvent,
  collectArticleGroups,
  collectArtifactGroups,
  collectPersistedTaskArticles,
  collectTaskArticles,
  getArtifactTitle,
  getArtifactSourceUrl,
  groupArticleEntries,
  mergeArticleEntries,
  normalizeArtifactFetchUrl,
  parseArtifactMarkdown,
} from '../public/assets/artifacts.js'

test('collectArtifactGroups keeps markdown files and attaches platform metadata', () => {
  const groups = collectArtifactGroups([
    {
      platform: 'github',
      files: [
        {
          name: 'github/deer-flow.md',
          fileType: 'markdown',
          url: '/data/tasks/task_demo/github/deer-flow.md',
        },
        {
          name: 'github/raw.json',
          fileType: 'json',
          url: '/data/tasks/task_demo/github/raw.json',
        },
      ],
    },
    {
      platform: 'reddit',
      files: [
        {
          name: 'reddit/agent-market.md',
          fileType: 'markdown',
          url: '/data/tasks/task_demo/reddit/agent-market.md',
        },
      ],
    },
    {
      platform: 'empty',
      files: [],
    },
  ])

  expect(groups).toEqual([
    {
      platform: 'github',
      files: [
        {
          name: 'github/deer-flow.md',
          fileType: 'markdown',
          url: '/data/tasks/task_demo/github/deer-flow.md',
          platform: 'github',
          title: 'deer-flow',
        },
      ],
    },
    {
      platform: 'reddit',
      files: [
        {
          name: 'reddit/agent-market.md',
          fileType: 'markdown',
          url: '/data/tasks/task_demo/reddit/agent-market.md',
          platform: 'reddit',
          title: 'agent-market',
        },
      ],
    },
  ])
})

test('collectArticleGroups builds right panel entries from task items', () => {
  const groups = collectArticleGroups({
    items: [
      {
        itemId: 'item_001',
        source: '36kr',
        sourceKey: '36kr.search',
        title: 'AI Agent 产品更新',
        url: 'https://example.com/articles/agent-search',
        detailStatus: 'succeeded',
      },
      {
        itemId: 'item_002',
        source: 'reddit',
        sourceKey: 'reddit.search',
        title: 'AI agent user discussion',
        url: 'https://reddit.com/r/demo/comments/1',
        detailStatus: 'succeeded',
      },
    ],
    platforms: [
      {
        platform: '36kr',
        files: [
          {
            name: 'AI Agent 产品更新.md',
            fileType: 'markdown',
            url: 'http://127.0.0.1:3000/data/tasks/task_demo/36kr/AI%20Agent%20产品更新.md',
          },
          {
            name: 'discovery.json',
            fileType: 'json',
            url: 'http://127.0.0.1:3000/data/tasks/task_demo/36kr/discovery.json',
          },
        ],
      },
      {
        platform: 'reddit',
        files: [
          {
            name: 'AI agent user discussion.md',
            fileType: 'markdown',
            url: 'http://127.0.0.1:3000/data/tasks/task_demo/reddit/AI%20agent%20user%20discussion.md',
          },
        ],
      },
    ],
  })

  expect(groups).toEqual([
    {
      platform: '36kr',
      articles: [
        {
          itemId: 'item_001',
          source: '36kr',
          sourceKey: '36kr.search',
          title: 'AI Agent 产品更新',
          url: 'https://example.com/articles/agent-search',
          detailStatus: 'succeeded',
          artifactName: 'AI Agent 产品更新.md',
          artifactUrl: 'http://127.0.0.1:3000/data/tasks/task_demo/36kr/AI%20Agent%20产品更新.md',
        },
      ],
    },
    {
      platform: 'reddit',
      articles: [
        {
          itemId: 'item_002',
          source: 'reddit',
          sourceKey: 'reddit.search',
          title: 'AI agent user discussion',
          url: 'https://reddit.com/r/demo/comments/1',
          detailStatus: 'succeeded',
          artifactName: 'AI agent user discussion.md',
          artifactUrl: 'http://127.0.0.1:3000/data/tasks/task_demo/reddit/AI%20agent%20user%20discussion.md',
        },
      ],
    },
  ])
})

test('collectArticleGroups falls back to markdown articles only when item index is empty', () => {
  const groups = collectArticleGroups({
    items: [],
    platforms: [
      {
        platform: 'zhihu',
        files: [
          {
            name: 'AI 视频工具评测.md',
            fileType: 'markdown',
            url: '/data/tasks/task_demo/zhihu/AI%20视频工具评测.md',
          },
        ],
      },
    ],
  })

  expect(groups).toEqual([
    {
      platform: 'zhihu',
      articles: [
        {
          itemId: null,
          source: 'zhihu',
          sourceKey: null,
          title: 'AI 视频工具评测',
          url: null,
          detailStatus: null,
          artifactName: 'AI 视频工具评测.md',
          artifactUrl: '/data/tasks/task_demo/zhihu/AI%20视频工具评测.md',
        },
      ],
    },
  ])
})

test('collectArticleGroups uses item artifact urls from the task detail payload', () => {
  const groups = collectArticleGroups({
    items: [
      {
        itemId: 'item_001',
        source: 'demo',
        sourceKey: 'demo.article',
        title: 'Article From Item Index',
        url: 'https://example.com/article',
        detailStatus: 'succeeded',
        artifactName: 'Article From Item Index.md',
        artifactUrl: 'http://127.0.0.1:3000/data/tasks/task_demo/demo/article.md',
      },
    ],
    platforms: [],
  })

  expect(groups).toEqual([
    {
      platform: 'demo',
      articles: [
        {
          itemId: 'item_001',
          source: 'demo',
          sourceKey: 'demo.article',
          title: 'Article From Item Index',
          url: 'https://example.com/article',
          detailStatus: 'succeeded',
          artifactName: 'Article From Item Index.md',
          artifactUrl: 'http://127.0.0.1:3000/data/tasks/task_demo/demo/article.md',
        },
      ],
    },
  ])
})

test('collectPersistedTaskArticles returns only articles with artifact urls', () => {
  const articles = collectPersistedTaskArticles({
    items: [
      {
        itemId: 'item_ready',
        source: 'github',
        sourceKey: 'github.repo',
        title: 'Persisted Article',
        url: 'https://example.com/persisted',
        artifactName: 'Persisted Article.md',
        artifactUrl: '/data/tasks/task_demo/github/Persisted%20Article.md',
      },
      {
        itemId: 'item_live_only',
        source: 'reddit',
        sourceKey: 'reddit.thread',
        title: 'Live Only Article',
        url: 'https://example.com/live',
        artifactName: null,
        artifactUrl: null,
      },
    ],
    platforms: [],
  })

  expect(articles).toEqual([
    expect.objectContaining({
      itemId: 'item_ready',
      title: 'Persisted Article',
      artifactUrl: '/data/tasks/task_demo/github/Persisted%20Article.md',
    }),
  ])
})

test('collectPersistedTaskArticles builds entries from platforms when items are hidden', () => {
  const articles = collectPersistedTaskArticles({
    platforms: [
      {
        platform: 'github',
        files: [
          {
            name: 'Persisted Article.md',
            fileType: 'markdown',
            url: '/data/tasks/task_demo/github/Persisted%20Article.md',
          },
        ],
      },
    ],
  })

  expect(articles).toEqual([
    expect.objectContaining({
      itemId: null,
      source: 'github',
      title: 'Persisted Article',
      artifactName: 'Persisted Article.md',
      artifactUrl: '/data/tasks/task_demo/github/Persisted%20Article.md',
    }),
  ])
})

test('collectPersistedTaskArticles stays empty before data is written to disk', () => {
  const liveArticles = applyCrawlDataEvent([], {
    type: 'item.accepted',
    payload: {
      itemId: 'item_live_only',
      source: 'github',
      sourceKey: 'github.repo',
      title: 'Live Accepted Article',
      url: 'https://example.com/live',
    },
  })

  expect(liveArticles).toHaveLength(1)
  expect(liveArticles[0].artifactUrl).toBeNull()
  expect(
    collectPersistedTaskArticles({
      items: [
        {
          itemId: 'item_live_only',
          source: 'github',
          sourceKey: 'github.repo',
          title: 'Live Accepted Article',
          url: 'https://example.com/live',
          artifactName: null,
          artifactUrl: null,
        },
      ],
      platforms: [],
    })
  ).toEqual([])
})

test('applyCrawlDataEvent turns crawl events into live article entries', () => {
  let articles = []

  articles = applyCrawlDataEvent(articles, {
    type: 'node.completed',
    payload: {
      node: 'runDiscovery',
      summary: {
        candidates: [
          {
            sourceKey: 'github.search',
            title: 'DeerFlow GitHub 项目',
            url: 'https://github.com/bytedance/deer-flow',
            rank: 1,
          },
        ],
      },
    },
  })

  expect(groupArticleEntries(articles)).toEqual([
    {
      platform: 'github',
      articles: [
        expect.objectContaining({
          source: 'github',
          sourceKey: 'github.search',
          title: 'DeerFlow GitHub 项目',
          url: 'https://github.com/bytedance/deer-flow',
          detailStatus: '发现候选',
          crawlStatus: 'candidate',
        }),
      ],
    },
  ])

  articles = applyCrawlDataEvent(articles, {
    type: 'command.started',
    payload: {
      commandId: 'cmd_detail_001',
      phase: 'detail',
      sourceKey: 'github.article',
      targetRef: 'https://github.com/bytedance/deer-flow',
    },
  })

  expect(articles).toHaveLength(1)
  expect(articles[0]).toMatchObject({
    title: 'DeerFlow GitHub 项目',
    detailStatus: '正在抓取',
    crawlStatus: 'fetching',
    commandId: 'cmd_detail_001',
  })

  articles = applyCrawlDataEvent(articles, {
    type: 'item.accepted',
    payload: {
      itemId: 'item_001',
      source: 'github',
      sourceKey: 'github.article',
      title: 'DeerFlow GitHub 项目',
      url: 'https://github.com/bytedance/deer-flow',
      detailStatus: 'succeeded',
      score: 0.95,
      matchedKeywords: ['DeerFlow'],
    },
  })

  expect(articles).toEqual([
    expect.objectContaining({
      itemId: 'item_001',
      source: 'github',
      sourceKey: 'github.article',
      title: 'DeerFlow GitHub 项目',
      url: 'https://github.com/bytedance/deer-flow',
      detailStatus: '可用证据',
      crawlStatus: 'accepted',
      score: 0.95,
      matchedKeywords: ['DeerFlow'],
    }),
  ])
})

test('mergeArticleEntries attaches persisted markdown details to live crawl entries', () => {
  const liveArticles = [
    {
      itemId: 'item_001',
      source: 'github',
      sourceKey: 'github.article',
      title: 'DeerFlow GitHub 项目',
      url: 'https://github.com/bytedance/deer-flow',
      detailStatus: '可用证据',
      crawlStatus: 'accepted',
      artifactName: null,
      artifactUrl: null,
    },
  ]
  const taskArticles = collectTaskArticles({
    items: [
      {
        itemId: 'item_001',
        source: 'github',
        sourceKey: 'github.article',
        title: 'DeerFlow GitHub 项目',
        url: 'https://github.com/bytedance/deer-flow',
        detailStatus: 'succeeded',
        artifactName: 'DeerFlow GitHub 项目.md',
        artifactUrl: '/data/tasks/task_demo/github/DeerFlow%20GitHub%20项目.md',
      },
    ],
    platforms: [],
  })

  expect(mergeArticleEntries(liveArticles, taskArticles)).toEqual([
    expect.objectContaining({
      itemId: 'item_001',
      source: 'github',
      sourceKey: 'github.article',
      title: 'DeerFlow GitHub 项目',
      url: 'https://github.com/bytedance/deer-flow',
      detailStatus: '可打开详情',
      crawlStatus: 'ready',
      artifactName: 'DeerFlow GitHub 项目.md',
      artifactUrl: '/data/tasks/task_demo/github/DeerFlow%20GitHub%20项目.md',
    }),
  ])
})

test('getArtifactTitle falls back to a readable markdown filename', () => {
  expect(getArtifactTitle({ name: 'platform/deer-flow.md' })).toBe('deer-flow')
  expect(getArtifactTitle({ title: 'DeerFlow GitHub 项目', name: 'platform/deer-flow.md' })).toBe(
    'DeerFlow GitHub 项目'
  )
  expect(getArtifactTitle({ name: '' })).toBe('未命名证据')
})

test('parseArtifactMarkdown extracts title metadata body and source url', () => {
  const detail = parseArtifactMarkdown(
    [
      '# DeerFlow GitHub 项目',
      '',
      '- 平台: GitHub',
      '- 类型：repository',
      '- 作者: Bytedance',
      '- 发布时间: 2026-05-01',
      '- URL: https://github.com/bytedance/deer-flow',
      '',
      '## 内容',
      'DeerFlow 是一个研究工作台项目。',
      '它包含 workspace、messages 和 artifacts。',
    ].join('\n'),
    'fallback-title'
  )

  expect(detail).toEqual({
    title: 'DeerFlow GitHub 项目',
    metadata: {
      平台: 'GitHub',
      类型: 'repository',
      作者: 'Bytedance',
      发布时间: '2026-05-01',
      URL: 'https://github.com/bytedance/deer-flow',
    },
    body: 'DeerFlow 是一个研究工作台项目。\n它包含 workspace、messages 和 artifacts。',
    raw: expect.stringContaining('# DeerFlow GitHub 项目'),
  })
  expect(getArtifactSourceUrl(detail)).toBe('https://github.com/bytedance/deer-flow')
})

test('parseArtifactMarkdown falls back when markdown has no standard sections', () => {
  const detail = parseArtifactMarkdown('plain markdown body', 'fallback-title')

  expect(detail).toEqual({
    title: 'fallback-title',
    metadata: {},
    body: 'plain markdown body',
    raw: 'plain markdown body',
  })
  expect(getArtifactSourceUrl(detail)).toBe('')
})

test('parseArtifactMarkdown only parses metadata before content heading', () => {
  const detail = parseArtifactMarkdown(
    '# T\n\n- URL: https://header.example\n\n## 内容\n- URL: https://body.example\n正文',
    'fallback'
  )

  expect(detail.metadata.URL).toBe('https://header.example')
  expect(getArtifactSourceUrl(detail)).toBe('https://header.example')
  expect(detail.body).toBe('- URL: https://body.example\n正文')
})

test('parseArtifactMarkdown preserves empty content sections', () => {
  const detail = parseArtifactMarkdown('# T\n\n## 内容\n', 'fallback')

  expect(detail).toEqual({
    title: 'T',
    metadata: {},
    body: '',
    raw: '# T\n\n## 内容\n',
  })
})

test('normalizeArtifactFetchUrl fetches task artifacts from the current app origin', () => {
  expect(
    normalizeArtifactFetchUrl(
      'http://127.0.0.1:3000/data/tasks/task_demo/36kr/article.md',
      'http://localhost:4173/'
    )
  ).toBe('/data/tasks/task_demo/36kr/article.md')
  expect(normalizeArtifactFetchUrl('/data/tasks/task_demo/36kr/article.md')).toBe(
    '/data/tasks/task_demo/36kr/article.md'
  )
  expect(normalizeArtifactFetchUrl('https://example.com/article.md', 'http://localhost:4173/')).toBe(
    'https://example.com/article.md'
  )
})
