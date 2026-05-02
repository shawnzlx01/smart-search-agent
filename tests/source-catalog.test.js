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

test('source catalog exposes expanded foreign and domestic media discovery sources', () => {
  const sourceCatalog = createSourceCatalog()
  const sourceKeys = sourceCatalog.listDiscoverySources().map((source) => source.sourceKey)

  expect(sourceKeys).toEqual(
    expect.arrayContaining([
      'google.search',
      'google-news.search',
      'wikipedia.search',
      'reddit.search',
      'twitter.search',
      'medium.search',
      'substack.search',
      'stackoverflow.search',
      'hackernews.search',
      'bbc.news',
      'reuters.search',
      'bloomberg.tech',
      'producthunt.today',
      'bilibili.search',
      'douyin.hashtag',
      'jike.search',
      'douban.search',
      'tieba.search',
      'sinablog.search',
      'v2ex.latest',
      'xiaoyuzhou.podcast',
    ])
  )
})

test('source catalog builds and normalizes generic foreign search results as search-only until hydrated', () => {
  const sourceCatalog = createSourceCatalog()
  const discoveryCommands = sourceCatalog.buildDiscoveryCommands({
    sourcePlans: [
      {
        sourceKey: 'google.search',
        keywords: ['AI agents'],
        discoveryLimit: 12,
      },
    ],
  })

  expect(discoveryCommands).toEqual([
    expect.objectContaining({
      source: 'google',
      sourceKey: 'google.search',
      contentType: 'webpage',
      keyword: 'AI agents',
      argv: ['opencli', 'google', 'search', 'AI agents', '--limit', '12', '--lang', 'en', '-f', 'json'],
    }),
  ])

  const candidates = sourceCatalog.parseDiscoveryOutput({
    ...discoveryCommands[0],
    commandId: 'cmd_google_discovery',
    stdout: JSON.stringify([
      {
        title: 'OpenAI Agents SDK',
        url: 'https://openai.github.io/openai-agents-js/',
        snippet: 'Build agentic applications with JavaScript and TypeScript.',
        type: 'result',
      },
    ]),
  })

  expect(candidates).toEqual([
    expect.objectContaining({
      source: 'google',
      sourceKey: 'google.search',
      contentType: 'webpage',
      title: 'OpenAI Agents SDK',
      url: 'https://openai.github.io/openai-agents-js/',
      snippet: 'Build agentic applications with JavaScript and TypeScript.',
      dedupeKey: 'https://openai.github.io/openai-agents-js/',
      discoveryCommandId: 'cmd_google_discovery',
    }),
  ])

  const items = sourceCatalog.normalizeItems({
    taskId: 'task_google',
    candidates,
    detailRuns: [],
    createItemId: () => 'item_google',
    errors: [],
  })

  expect(items).toEqual([
    expect.objectContaining({
      itemId: 'item_google',
      taskId: 'task_google',
      source: 'google',
      sourceKey: 'google.search',
      contentType: 'webpage',
      title: 'OpenAI Agents SDK',
      url: 'https://openai.github.io/openai-agents-js/',
      snippet: 'Build agentic applications with JavaScript and TypeScript.',
      articleContent: null,
      detailStatus: 'search_only',
    }),
  ])
})

test('source catalog hydrates generic web search results from saved web markdown', () => {
  const sourceCatalog = createSourceCatalog()
  const candidates = sourceCatalog.parseDiscoveryOutput({
    source: 'google',
    sourceKey: 'google.search',
    commandId: 'cmd_google_discovery',
    stdout: JSON.stringify([
      {
        title: 'OpenAI Agents SDK',
        url: 'https://openai.github.io/openai-agents-js/',
        snippet: 'Build agentic applications with JavaScript and TypeScript.',
        type: 'result',
      },
    ]),
  })
  const detailCommands = sourceCatalog.buildDetailCommands(candidates)

  expect(detailCommands).toEqual([
    expect.objectContaining({
      source: 'google',
      sourceKey: 'web.read',
      candidateId: candidates[0].candidateId,
      targetRef: 'https://openai.github.io/openai-agents-js/',
      contentType: 'webpage',
      captureSavedMarkdown: true,
      argv: expect.arrayContaining([
        'opencli',
        'web',
        'read',
        '--url',
        'https://openai.github.io/openai-agents-js/',
      ]),
    }),
  ])

  const items = sourceCatalog.normalizeItems({
    taskId: 'task_google_detail',
    candidates,
    detailRuns: [
      {
        ...detailCommands[0],
        commandId: 'cmd_web_read',
        status: 'succeeded',
        stdout: JSON.stringify([
          {
            title: 'OpenAI Agents SDK',
            status: 'success',
            markdown: '# OpenAI Agents SDK\n\nBuild agentic applications with JavaScript and TypeScript.',
          },
        ]),
      },
    ],
    createItemId: () => 'item_google_detail',
    errors: [],
  })

  expect(items).toEqual([
    expect.objectContaining({
      itemId: 'item_google_detail',
      articleContent: '# OpenAI Agents SDK\n\nBuild agentic applications with JavaScript and TypeScript.',
      detailStatus: 'succeeded',
      detailCommandIds: ['cmd_web_read'],
    }),
  ])
})

test('source catalog hydrates Zhihu zhuanlan article search results from saved markdown', () => {
  const sourceCatalog = createSourceCatalog()
  const candidates = sourceCatalog.parseDiscoveryOutput({
    source: 'zhihu',
    sourceKey: 'zhihu.search',
    commandId: 'cmd_zhihu_discovery',
    stdout: JSON.stringify([
      {
        rank: 1,
        title: '我实测过的9个AI Agent Skills',
        type: 'article',
        author: '雁南飞',
        url: 'https://zhuanlan.zhihu.com/p/2026973068703151620',
      },
    ]),
  })
  const detailCommands = sourceCatalog.buildDetailCommands(candidates)

  expect(detailCommands).toEqual([
    expect.objectContaining({
      source: 'zhihu',
      sourceKey: 'zhihu.article',
      candidateId: candidates[0].candidateId,
      targetRef: 'https://zhuanlan.zhihu.com/p/2026973068703151620',
      contentType: 'discussion',
      captureSavedMarkdown: true,
      argv: [
        'opencli',
        'zhihu',
        'download',
        '--url',
        'https://zhuanlan.zhihu.com/p/2026973068703151620',
        '--download-images',
        'false',
        '-f',
        'json',
      ],
    }),
  ])

  const items = sourceCatalog.normalizeItems({
    taskId: 'task_zhihu_article',
    candidates,
    detailRuns: [
      {
        ...detailCommands[0],
        commandId: 'cmd_zhihu_article',
        status: 'succeeded',
        stdout: JSON.stringify([
          {
            title: '我实测过的9个AI Agent Skills',
            status: 'success',
            markdown: '# 我实测过的9个AI Agent Skills\n\nAI Agent Skills 正文内容',
          },
        ]),
      },
    ],
    createItemId: () => 'item_zhihu_article',
    errors: [],
  })

  expect(items).toEqual([
    expect.objectContaining({
      itemId: 'item_zhihu_article',
      articleContent: '# 我实测过的9个AI Agent Skills\n\nAI Agent Skills 正文内容',
      detailStatus: 'succeeded',
      detailCommandIds: ['cmd_zhihu_article'],
    }),
  ])
})

test('source catalog hydrates additional URL-based search sources with web read', () => {
  const sourceCatalog = createSourceCatalog()

  for (const sourceKey of ['devto.tag', 'bbc.news', 'v2ex.hot', 'google-scholar.search']) {
    const candidates = sourceCatalog.parseDiscoveryOutput({
      sourceKey,
      commandId: `cmd_${sourceKey}`,
      stdout: JSON.stringify([
        {
          title: `${sourceKey} result`,
          url: `https://example.com/${sourceKey}`,
          summary: `${sourceKey} summary`,
        },
      ]),
    })
    const detailCommands = sourceCatalog.buildDetailCommands(candidates)

    expect(detailCommands).toEqual([
      expect.objectContaining({
        sourceKey: 'web.read',
        targetRef: `https://example.com/${sourceKey}`,
        captureSavedMarkdown: true,
        argv: expect.arrayContaining(['opencli', 'web', 'read']),
      }),
    ])
  }
})

test('source catalog hydrates stable URL-backed sources that previously lacked details', () => {
  const sourceCatalog = createSourceCatalog()

  for (const sourceKey of [
    'baidu-scholar.search',
    'cnki.search',
    'wanfang.search',
    'gov-policy.search',
  ]) {
    const source = sourceCatalog.getDiscoverySource(sourceKey)
    expect(source.supportsDetail).toBe(true)

    const candidates = sourceCatalog.parseDiscoveryOutput({
      sourceKey,
      commandId: `cmd_${sourceKey}`,
      stdout: JSON.stringify([
        {
          title: `${sourceKey} result`,
          url: `https://example.com/${sourceKey}`,
          abstract: `${sourceKey} abstract`,
        },
      ]),
    })
    const detailCommands = sourceCatalog.buildDetailCommands(candidates)

    expect(detailCommands).toEqual([
      expect.objectContaining({
        sourceKey: 'web.read',
        targetRef: `https://example.com/${sourceKey}`,
        captureSavedMarkdown: true,
        argv: expect.arrayContaining(['opencli', 'web', 'read']),
      }),
    ])
  }
})

test('source catalog hydrates wikipedia summaries as article content', () => {
  const sourceCatalog = createSourceCatalog()
  const candidates = sourceCatalog.parseDiscoveryOutput({
    source: 'wikipedia',
    sourceKey: 'wikipedia.search',
    commandId: 'cmd_wikipedia_discovery',
    stdout: JSON.stringify([
      {
        title: 'Intelligent agent',
        pageid: 123,
        url: 'https://en.wikipedia.org/wiki/Intelligent_agent',
      },
    ]),
  })
  const detailCommands = sourceCatalog.buildDetailCommands(candidates)

  expect(detailCommands).toEqual([
    expect.objectContaining({
      sourceKey: 'wikipedia.summary',
      targetRef: 'Intelligent agent',
      argv: ['opencli', 'wikipedia', 'summary', 'Intelligent agent', '--lang', 'en', '-f', 'json'],
    }),
  ])

  const items = sourceCatalog.normalizeItems({
    taskId: 'task_wikipedia',
    candidates,
    detailRuns: [
      {
        ...detailCommands[0],
        commandId: 'cmd_wikipedia_summary',
        status: 'succeeded',
        stdout: JSON.stringify({
          title: 'Intelligent agent',
          extract: 'In artificial intelligence, an intelligent agent is an entity that perceives its environment.',
          url: 'https://en.wikipedia.org/wiki/Intelligent_agent',
        }),
      },
    ],
    createItemId: () => 'item_wikipedia',
    errors: [],
  })

  expect(items).toEqual([
    expect.objectContaining({
      itemId: 'item_wikipedia',
      articleContent: 'In artificial intelligence, an intelligent agent is an entity that perceives its environment.',
      detailStatus: 'succeeded',
      detailCommandIds: ['cmd_wikipedia_summary'],
    }),
  ])
})

test('source catalog hydrates bilibili video metadata and subtitles', () => {
  const sourceCatalog = createSourceCatalog()
  const candidates = sourceCatalog.parseDiscoveryOutput({
    source: 'bilibili',
    sourceKey: 'bilibili.search',
    commandId: 'cmd_bilibili_discovery',
    stdout: JSON.stringify([
      {
        title: 'AI Agent 教程',
        author: 'Agent开发',
        url: 'https://www.bilibili.com/video/BV12kXfBVEer',
      },
    ]),
  })
  const detailCommands = sourceCatalog.buildDetailCommands(candidates)

  expect(detailCommands).toEqual([
    expect.objectContaining({
      sourceKey: 'bilibili.video',
      targetRef: 'BV12kXfBVEer',
      argv: ['opencli', 'bilibili', 'video', 'BV12kXfBVEer', '-f', 'json'],
    }),
    expect.objectContaining({
      sourceKey: 'bilibili.subtitle',
      targetRef: 'BV12kXfBVEer',
      argv: ['opencli', 'bilibili', 'subtitle', 'BV12kXfBVEer', '-f', 'json'],
    }),
  ])

  const items = sourceCatalog.normalizeItems({
    taskId: 'task_bilibili',
    candidates,
    detailRuns: [
      {
        ...detailCommands[0],
        commandId: 'cmd_bilibili_video',
        status: 'succeeded',
        stdout: JSON.stringify({ title: 'AI Agent 教程', description: '视频简介：AI Agent 开发教程' }),
      },
      {
        ...detailCommands[1],
        commandId: 'cmd_bilibili_subtitle',
        status: 'succeeded',
        stdout: JSON.stringify([{ text: '字幕正文：AI Agent 从入门到实践' }]),
      },
    ],
    createItemId: () => 'item_bilibili',
    errors: [],
  })

  expect(items).toEqual([
    expect.objectContaining({
      itemId: 'item_bilibili',
      articleContent: expect.stringContaining('视频简介：AI Agent 开发教程'),
      transcript: expect.stringContaining('字幕正文：AI Agent 从入门到实践'),
      detailStatus: 'succeeded',
      detailCommandIds: ['cmd_bilibili_video', 'cmd_bilibili_subtitle'],
    }),
  ])
})

test('source catalog builds domestic community detail commands from discovered ids', () => {
  const sourceCatalog = createSourceCatalog()
  const cases = [
    {
      sourceKey: 'jike.search',
      row: {
        content: '即刻 AI Agent 讨论',
        url: 'https://web.okjike.com/originalPost/69e986ec25bae5661239d286',
      },
      expected: {
        sourceKey: 'jike.post',
        targetRef: '69e986ec25bae5661239d286',
        argv: ['opencli', 'jike', 'post', '69e986ec25bae5661239d286', '-f', 'json'],
      },
    },
    {
      sourceKey: 'tieba.search',
      row: {
        title: '贴吧 AI Agent 讨论',
        id: '10628756304',
        url: 'https://tieba.baidu.com/p/10628756304',
      },
      expected: {
        sourceKey: 'tieba.read',
        targetRef: '10628756304',
        argv: ['opencli', 'tieba', 'read', '10628756304', '-f', 'json'],
      },
    },
    {
      sourceKey: 'hupu.search',
      row: {
        title: '虎扑 AI Agent 讨论',
        url: 'https://bbs.hupu.com/638704981.html',
      },
      expected: {
        sourceKey: 'hupu.detail',
        targetRef: '638704981',
        argv: ['opencli', 'hupu', 'detail', '638704981', '-f', 'json'],
      },
    },
    {
      sourceKey: 'nowcoder.search',
      row: {
        title: '牛客 AI Agent 面经',
        id: '95e88b7e7933476ab4883dc0922da790',
      },
      expected: {
        sourceKey: 'nowcoder.detail',
        targetRef: '95e88b7e7933476ab4883dc0922da790',
        argv: ['opencli', 'nowcoder', 'detail', '95e88b7e7933476ab4883dc0922da790', '-f', 'json'],
      },
    },
  ]

  for (const entry of cases) {
    const candidates = sourceCatalog.parseDiscoveryOutput({
      sourceKey: entry.sourceKey,
      commandId: `cmd_${entry.sourceKey}`,
      stdout: JSON.stringify([entry.row]),
    })

    expect(sourceCatalog.buildDetailCommands(candidates)).toEqual([
      expect.objectContaining(entry.expected),
    ])
  }
})

test('source catalog builds keyword option commands for domestic media sources', () => {
  const sourceCatalog = createSourceCatalog()
  const discoveryCommands = sourceCatalog.buildDiscoveryCommands({
    sourcePlans: [
      {
        sourceKey: 'douyin.hashtag',
        keywords: ['AI Agent'],
        discoveryLimit: 7,
      },
    ],
  })

  expect(discoveryCommands).toEqual([
    expect.objectContaining({
      source: 'douyin',
      sourceKey: 'douyin.hashtag',
      contentType: 'topic',
      keyword: 'AI Agent',
      argv: ['opencli', 'douyin', 'hashtag', 'search', '--keyword', 'AI Agent', '--limit', '7', '-f', 'json'],
    }),
  ])
})

test('source catalog builds detail commands for stable identifier-backed sources', () => {
  const sourceCatalog = createSourceCatalog()
  const cases = [
    {
      sourceKey: 'apple-podcasts.search',
      row: {
        id: '1531004546',
        title: 'The AI Podcast',
      },
      expectedCommands: [
        {
          sourceKey: 'apple-podcasts.episodes',
          targetRef: '1531004546',
          argv: ['opencli', 'apple-podcasts', 'episodes', '1531004546', '--limit', '10', '-f', 'json'],
        },
      ],
    },
    {
      sourceKey: 'imdb.search',
      row: {
        id: 'tt1375666',
        title: 'Inception',
        type: 'movie',
      },
      expectedCommands: [
        {
          sourceKey: 'imdb.title',
          targetRef: 'tt1375666',
          argv: ['opencli', 'imdb', 'title', 'tt1375666', '-f', 'json'],
        },
      ],
    },
    {
      sourceKey: 'imdb.search',
      row: {
        id: 'nm0634240',
        title: 'Christopher Nolan',
        type: 'person',
      },
      expectedCommands: [
        {
          sourceKey: 'imdb.person',
          targetRef: 'nm0634240',
          argv: ['opencli', 'imdb', 'person', 'nm0634240', '--limit', '10', '-f', 'json'],
        },
      ],
    },
    {
      sourceKey: 'xiaoyuzhou.podcast',
      commandKeyword: '64f0c0e37c9d4e3d8c2c6a11',
      row: {
        title: '科技早知道',
        description: '科技播客简介',
      },
      expectedCommands: [
        {
          sourceKey: 'xiaoyuzhou.podcast-episodes',
          targetRef: '64f0c0e37c9d4e3d8c2c6a11',
          argv: [
            'opencli',
            'xiaoyuzhou',
            'podcast-episodes',
            '64f0c0e37c9d4e3d8c2c6a11',
            '--limit',
            '10',
            '-f',
            'json',
          ],
        },
      ],
    },
    {
      sourceKey: 'xueqiu.search',
      row: {
        symbol: 'SH600519',
        name: '贵州茅台',
      },
      expectedCommands: [
        {
          sourceKey: 'xueqiu.stock',
          targetRef: 'SH600519',
          argv: ['opencli', 'xueqiu', 'stock', 'SH600519', '-f', 'json'],
        },
        {
          sourceKey: 'xueqiu.comments',
          targetRef: 'SH600519',
          argv: ['opencli', 'xueqiu', 'comments', 'SH600519', '--limit', '10', '-f', 'json'],
        },
      ],
    },
    {
      sourceKey: 'weread.search',
      row: {
        bookId: '3300029705',
        title: '智能时代',
      },
      expectedCommands: [
        {
          sourceKey: 'weread.book',
          targetRef: '3300029705',
          argv: ['opencli', 'weread', 'book', '3300029705', '-f', 'json'],
        },
      ],
    },
    {
      sourceKey: 'zsxq.search',
      row: {
        topic_id: '2855122481822211',
        title: 'AI Agent 讨论',
      },
      expectedCommands: [
        {
          sourceKey: 'zsxq.topic',
          targetRef: '2855122481822211',
          argv: ['opencli', 'zsxq', 'topic', '2855122481822211', '--comment_limit', '20', '-f', 'json'],
        },
      ],
    },
  ]

  for (const entry of cases) {
    const source = sourceCatalog.getDiscoverySource(entry.sourceKey)
    expect(source.supportsDetail).toBe(true)

    const candidates = sourceCatalog.parseDiscoveryOutput({
      sourceKey: entry.sourceKey,
      keyword: entry.commandKeyword,
      commandId: `cmd_${entry.sourceKey}`,
      stdout: JSON.stringify([entry.row]),
    })

    expect(sourceCatalog.buildDetailCommands(candidates)).toEqual(
      entry.expectedCommands.map((expected) => expect.objectContaining(expected))
    )
  }
})

test('source catalog normalizes generic detail rows into article content', () => {
  const sourceCatalog = createSourceCatalog()
  const candidates = sourceCatalog.parseDiscoveryOutput({
    sourceKey: 'weread.search',
    commandId: 'cmd_weread_search',
    stdout: JSON.stringify([
      {
        bookId: '3300029705',
        title: '智能时代',
        author: '吴军',
      },
    ]),
  })
  const detailCommands = sourceCatalog.buildDetailCommands(candidates)

  const items = sourceCatalog.normalizeItems({
    taskId: 'task_weread_detail',
    candidates,
    detailRuns: [
      {
        ...detailCommands[0],
        commandId: 'cmd_weread_book',
        status: 'succeeded',
        stdout: JSON.stringify({
          title: '智能时代',
          author: '吴军',
          intro: '人工智能如何重塑未来社会。',
        }),
      },
    ],
    createItemId: () => 'item_weread_detail',
    errors: [],
  })

  expect(items).toEqual([
    expect.objectContaining({
      itemId: 'item_weread_detail',
      articleContent: expect.stringContaining('人工智能如何重塑未来社会。'),
      detailStatus: 'succeeded',
      detailCommandIds: ['cmd_weread_book'],
    }),
  ])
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
