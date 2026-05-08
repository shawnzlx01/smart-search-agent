import { expect, test } from 'bun:test'
import { access, mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createTaskStore } from '../src/lib/task-store.js'

async function withTempDir(run) {
  const dir = await mkdtemp(join(tmpdir(), 'smart-search-agent-task-store-'))

  try {
    await run(dir)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

async function exists(path) {
  try {
    await access(path)
    return true
  } catch {
    return false
  }
}

test('task summary exposes focusTopic instead of track and intent', async () => {
  await withTempDir(async (dataDir) => {
    const taskStore = createTaskStore({
      dataDir,
      generateTaskId: () => 'task_demo_summary',
    })
    const task = await taskStore.createTask({
      query: '最近 AI Agent 方向有哪些热门产品、文章和讨论',
      requestId: 'req_task_summary',
    })

    await taskStore.updateTask(task.taskId, (taskRecord) => {
      taskRecord.activePlan = {
        focusTopic: 'AI Agent',
        keywords: ['AI Agent 热门产品', 'AI Agent 文章', 'AI Agent 讨论'],
        sourcePlans: [
          {
            sourceKey: '36kr.search',
            keywords: ['AI Agent 热门产品', 'AI Agent 文章', 'AI Agent 讨论'],
            discoveryLimit: 10,
          },
        ],
      }
      return taskRecord
    })

    const summary = await taskStore.getTaskSummary(task.taskId)

    expect(summary.planSummary).toEqual({
      focusTopic: 'AI Agent',
      keywords: ['AI Agent 热门产品', 'AI Agent 文章', 'AI Agent 讨论'],
      sources: ['36kr.search'],
    })
  })
})

test('task summary and detail expose normalized status fields', async () => {
  await withTempDir(async (dataDir) => {
    const taskStore = createTaskStore({
      dataDir,
      generateTaskId: () => 'task_demo_detail',
    })
    const task = await taskStore.createTask({
      query: '最近 AI Agent 方向有哪些热门产品、文章和讨论',
      requestId: 'req_task_detail',
    })

    const summary = await taskStore.getTaskSummary(task.taskId)
    const detail = await taskStore.getTaskDetail(task.taskId)

    expect(summary.activeNode).toBeNull()
    expect(summary.lastEventAt).toBe(task.createdAt)
    expect(detail).toEqual({
      taskId: task.taskId,
      query: '最近 AI Agent 方向有哪些热门产品、文章和讨论',
      status: 'queued',
      createdAt: task.createdAt,
      startedAt: null,
      finishedAt: null,
      dataReadyAt: null,
      reportStatus: 'pending',
      progress: {
        phase: 'queued',
        discoveryTotal: 0,
        discoveryDone: 0,
        detailTotal: 0,
        detailDone: 0,
        itemCount: 0,
      },
      activeNode: null,
      lastEventAt: task.createdAt,
      itemCount: 0,
      errorCount: 0,
      timing: {
        totalMs: null,
        dataReadyMs: null,
        wikiMs: null,
        nodes: [],
      },
      items: [],
      platforms: [],
      wiki: {
        indexUrl: null,
        overviewUrl: null,
        pageCount: 0,
        pages: [],
      },
    })
  })
})

test('task detail exposes item index for the product workspace', async () => {
  await withTempDir(async (dataDir) => {
    const taskStore = createTaskStore({
      dataDir,
      generateTaskId: () => 'task_demo_items',
    })
    const task = await taskStore.createTask({
      query: 'AI Agent 搜索产品',
      requestId: 'req_task_items',
    })

    await taskStore.updateTask(task.taskId, (taskRecord) => {
      taskRecord.status = 'completed'
      taskRecord.itemIndex = [
        {
          itemId: 'item_001',
          source: 'demo',
          sourceKey: 'demo.article',
          title: 'AI Agent 搜索产品更新',
          url: 'https://example.com/agent-search',
          detailStatus: 'fetched',
        },
      ]
      return taskRecord
    })

    const detail = await taskStore.getTaskDetail(task.taskId)

    expect(detail.items).toEqual([
      {
        itemId: 'item_001',
        source: 'demo',
        sourceKey: 'demo.article',
        title: 'AI Agent 搜索产品更新',
        url: 'https://example.com/agent-search',
        detailStatus: 'fetched',
        artifactName: null,
        artifactUrl: null,
      },
    ])
  })
})

test('task detail maps item index entries to persisted article markdown by source url', async () => {
  await withTempDir(async (dataDir) => {
    const taskStore = createTaskStore({
      dataDir,
      generateTaskId: () => 'task_demo_item_artifact_url',
    })
    const task = await taskStore.createTask({
      query: 'AI Agent 搜索产品',
      requestId: 'req_task_item_artifact_url',
    })
    const item = {
      itemId: 'item_001',
      source: 'demo',
      sourceKey: 'demo.article',
      contentType: 'article',
      title: 'AI/Agent: Demo?',
      url: 'https://example.com/agent-search?utm=demo#section',
      author: 'OpenAI',
      publishedAt: '2026-05-06',
      detailStatus: 'succeeded',
      articleContent: 'AI Agent 搜索产品正文内容',
      transcript: null,
    }

    await taskStore.writeItems(task.taskId, [item])
    await taskStore.updateTask(task.taskId, (taskRecord) => {
      taskRecord.status = 'completed'
      taskRecord.itemIndex = [
        {
          itemId: item.itemId,
          source: item.source,
          sourceKey: item.sourceKey,
          title: item.title,
          url: item.url,
          detailStatus: item.detailStatus,
        },
      ]
      return taskRecord
    })

    const detail = await taskStore.getTaskDetail(task.taskId)

    expect(detail.items).toEqual([
      {
        itemId: 'item_001',
        source: 'demo',
        sourceKey: 'demo.article',
        title: 'AI/Agent: Demo?',
        url: 'https://example.com/agent-search?utm=demo#section',
        detailStatus: 'succeeded',
        artifactName: 'AI Agent Demo.md',
        artifactUrl:
          'http://127.0.0.1:3000/data/tasks/task_demo_item_artifact_url/demo/AI%20Agent%20Demo.md',
      },
    ])
  })
})

test('task store writes platform phase summaries and deduplicated markdown files', async () => {
  await withTempDir(async (dataDir) => {
    const taskStore = createTaskStore({
      dataDir,
      generateTaskId: () => 'task_demo_artifacts',
    })
    const task = await taskStore.createTask({
      query: 'AI Agent 视频',
      requestId: 'req_task_artifacts',
    })

    await taskStore.writePhaseCommands(task.taskId, 'discovery', [
      {
        commandId: 'cmd_discovery_001',
        phase: 'discovery',
        source: 'youtube',
        sourceKey: 'youtube.search',
        status: 'succeeded',
      },
    ])
    await taskStore.writePhaseCommands(task.taskId, 'detail', [
      {
        commandId: 'cmd_detail_001',
        phase: 'detail',
        source: 'youtube',
        sourceKey: 'youtube.video',
        status: 'succeeded',
      },
      {
        commandId: 'cmd_detail_002',
        phase: 'detail',
        source: 'youtube',
        sourceKey: 'youtube.transcript',
        status: 'succeeded',
      },
    ])
    await taskStore.writeItems(task.taskId, [
      {
        itemId: 'item_001',
        source: 'youtube',
        sourceKey: 'youtube.search',
        contentType: 'video',
        title: 'AI/Agent: Demo?',
        url: 'https://youtube.com/watch?v=demo-1',
        author: 'OpenAI',
        publishedAt: '2026-04-23',
        detailStatus: 'succeeded',
        transcript: '第一条字幕',
        articleContent: '第一条简介',
        snippet: '第一条摘要',
      },
      {
        itemId: 'item_002',
        source: 'youtube',
        sourceKey: 'youtube.search',
        contentType: 'video',
        title: 'AI/Agent: Demo?',
        url: 'https://youtube.com/watch?v=demo-2',
        author: 'OpenAI',
        publishedAt: '2026-04-24',
        detailStatus: 'succeeded',
        transcript: null,
        articleContent: '第二条简介',
        snippet: '第二条摘要',
      },
    ])

    const platformDir = join(dataDir, 'tasks', task.taskId, 'youtube')
    const files = (await readdir(platformDir)).sort()
    const discoveryJson = JSON.parse(await readFile(join(platformDir, 'discovery.json'), 'utf8'))
    const detailJson = JSON.parse(await readFile(join(platformDir, 'detail.json'), 'utf8'))
    const firstMarkdown = await readFile(join(platformDir, 'AI Agent Demo.md'), 'utf8')
    const secondMarkdown = await readFile(join(platformDir, 'AI Agent Demo-2.md'), 'utf8')

    expect(files).toEqual([
      'AI Agent Demo-2.md',
      'AI Agent Demo.md',
      'detail.json',
      'discovery.json',
    ])
    expect(discoveryJson).toEqual([
      expect.objectContaining({
        commandId: 'cmd_discovery_001',
        source: 'youtube',
      }),
    ])
    expect(detailJson.map((entry) => entry.commandId)).toEqual([
      'cmd_detail_001',
      'cmd_detail_002',
    ])
    expect(firstMarkdown).toContain('第一条字幕')
    expect(secondMarkdown).toContain('第二条简介')
  })
})

test('task store skips markdown persistence for items without article content or transcript', async () => {
  await withTempDir(async (dataDir) => {
    const taskStore = createTaskStore({
      dataDir,
      generateTaskId: () => 'task_demo_skip_empty_markdown',
    })
    const task = await taskStore.createTask({
      query: 'AI Agent 讨论',
      requestId: 'req_skip_empty_markdown',
    })

    await taskStore.writeItems(task.taskId, [
      {
        itemId: 'item_001',
        source: 'weibo',
        sourceKey: 'weibo.search',
        contentType: 'post',
        title: '只抓到摘要',
        url: 'https://weibo.com/demo-1',
        author: 'OpenAI',
        publishedAt: '2026-04-24',
        detailStatus: 'succeeded',
        transcript: null,
        articleContent: null,
        snippet: '这是一段摘要，不应该触发落盘',
      },
      {
        itemId: 'item_002',
        source: 'weibo',
        sourceKey: 'weibo.search',
        contentType: 'post',
        title: '抓到正文',
        url: 'https://weibo.com/demo-2',
        author: 'OpenAI',
        publishedAt: '2026-04-24',
        detailStatus: 'succeeded',
        transcript: null,
        articleContent: '这是一段正文内容',
        snippet: '这是一段摘要',
      },
    ])

    const platformDir = join(dataDir, 'tasks', task.taskId, 'weibo')
    const files = (await readdir(platformDir)).sort()
    const markdown = await readFile(join(platformDir, '抓到正文.md'), 'utf8')

    expect(files).toEqual(['抓到正文.md'])
    expect(markdown).toContain('这是一段正文内容')
    expect(markdown).not.toContain('这是一段摘要，不应该触发落盘')
  })
})

test('task store writes rejected item decisions and exposes rejection counts', async () => {
  await withTempDir(async (dataDir) => {
    const taskStore = createTaskStore({
      dataDir,
      publicBaseUrl: 'https://smart-search.local',
      generateTaskId: () => 'task_rejected_items',
    })
    const task = await taskStore.createTask({
      query: 'AI Agent 行业资讯',
      requestId: 'req_rejected_items',
    })

    await taskStore.writeRejectedItems(task.taskId, [
      {
        itemId: 'item_rejected_1',
        source: 'weibo',
        sourceKey: 'weibo.search',
        title: '只有标题',
        url: 'https://weibo.com/1',
        reasons: ['PRIMARY_CONTENT_MISSING'],
        score: 0,
      },
    ])

    const summary = await taskStore.getTaskSummary(task.taskId)
    const storedTask = await taskStore.getTask(task.taskId)
    const runDirExists = await exists(join(dataDir, 'tasks', task.taskId, 'run'))

    expect(summary.rejectedItemCount).toBe(1)
    expect(runDirExists).toBe(false)
    expect(storedTask.diagnostics.rejectedItems).toEqual([
      expect.objectContaining({
        itemId: 'item_rejected_1',
        source: 'weibo',
        reasons: ['PRIMARY_CONTENT_MISSING'],
      }),
    ])
  })
})

test('task store replaces rejected item decisions on repeated writes', async () => {
  await withTempDir(async (dataDir) => {
    const taskStore = createTaskStore({
      dataDir,
      generateTaskId: () => 'task_rejected_items_rewrite',
    })
    const task = await taskStore.createTask({
      query: 'AI Agent 行业资讯',
      requestId: 'req_rejected_items_rewrite',
    })

    await taskStore.writeRejectedItems(task.taskId, [
      {
        itemId: 'item_rejected_old',
        source: 'weibo',
        sourceKey: 'weibo.search',
        title: '旧条目',
        url: 'https://weibo.com/old',
        reasons: ['PRIMARY_CONTENT_MISSING'],
        score: 0,
      },
    ])

    await taskStore.writeRejectedItems(task.taskId, [
      {
        itemId: 'item_rejected_1',
        source: 'weibo',
        sourceKey: 'weibo.search',
        title: '只有标题',
        url: 'https://weibo.com/1',
        reasons: ['PRIMARY_CONTENT_MISSING'],
        score: 0,
      },
      {
        itemId: 'item_rejected_2',
        source: 'youtube',
        sourceKey: 'youtube.search',
        title: '只有摘要',
        url: 'https://youtube.com/watch?v=2',
        reasons: ['DETAIL_CONTENT_MISSING'],
        score: 0.1,
      },
    ])

    const summary = await taskStore.getTaskSummary(task.taskId)
    const storedTask = await taskStore.getTask(task.taskId)
    const runDirExists = await exists(join(dataDir, 'tasks', task.taskId, 'run'))

    expect(summary.rejectedItemCount).toBe(2)
    expect(runDirExists).toBe(false)
    expect(storedTask.diagnostics.rejectedItems).toEqual([
      expect.objectContaining({
        itemId: 'item_rejected_1',
        reasons: ['PRIMARY_CONTENT_MISSING'],
      }),
      expect.objectContaining({
        itemId: 'item_rejected_2',
        reasons: ['DETAIL_CONTENT_MISSING'],
      }),
    ])
  })
})

test('task store truncates long Chinese markdown filenames to 64 characters', async () => {
  await withTempDir(async (dataDir) => {
    const taskStore = createTaskStore({
      dataDir,
      generateTaskId: () => 'task_demo_long_chinese_filename',
    })
    const task = await taskStore.createTask({
      query: 'AI Agent 微博',
      requestId: 'req_long_chinese_filename',
    })
    const title = '中'.repeat(80)
    const expectedFileName = `${'中'.repeat(64)}.md`

    await taskStore.writeItems(task.taskId, [
      {
        itemId: 'item_001',
        source: 'weibo',
        sourceKey: 'weibo.search',
        contentType: 'post',
        title,
        url: 'https://weibo.com/demo-long-title',
        author: 'OpenAI',
        publishedAt: '2026-04-24',
        detailStatus: 'succeeded',
        transcript: null,
        articleContent: '这是一段正文内容',
        snippet: null,
      },
    ])

    const platformDir = join(dataDir, 'tasks', task.taskId, 'weibo')
    const files = await readdir(platformDir)
    const markdown = await readFile(join(platformDir, expectedFileName), 'utf8')

    expect(files).toEqual([expectedFileName])
    expect(markdown).toContain(`# ${title}`)
  })
})

test('task store truncates long English markdown filenames to 100 characters and deduplicates', async () => {
  await withTempDir(async (dataDir) => {
    const taskStore = createTaskStore({
      dataDir,
      generateTaskId: () => 'task_demo_long_english_filename',
    })
    const task = await taskStore.createTask({
      query: 'AI Agent posts',
      requestId: 'req_long_english_filename',
    })
    const title = 'a'.repeat(120)
    const expectedBaseName = 'a'.repeat(100)

    await taskStore.writeItems(task.taskId, [
      {
        itemId: 'item_001',
        source: 'weibo',
        sourceKey: 'weibo.search',
        contentType: 'post',
        title,
        url: 'https://weibo.com/demo-long-title-1',
        author: 'OpenAI',
        publishedAt: '2026-04-24',
        detailStatus: 'succeeded',
        transcript: null,
        articleContent: 'First body',
        snippet: null,
      },
      {
        itemId: 'item_002',
        source: 'weibo',
        sourceKey: 'weibo.search',
        contentType: 'post',
        title,
        url: 'https://weibo.com/demo-long-title-2',
        author: 'OpenAI',
        publishedAt: '2026-04-24',
        detailStatus: 'succeeded',
        transcript: null,
        articleContent: 'Second body',
        snippet: null,
      },
    ])

    const platformDir = join(dataDir, 'tasks', task.taskId, 'weibo')
    const files = (await readdir(platformDir)).sort()

    expect(files).toEqual([`${expectedBaseName}-2.md`, `${expectedBaseName}.md`])
  })
})

test('task store writes wiki artifacts and exposes public wiki metadata', async () => {
  await withTempDir(async (dataDir) => {
    const taskStore = createTaskStore({
      dataDir,
      publicBaseUrl: 'https://smart-search.local',
      generateTaskId: () => 'task_demo_wiki',
    })
    const task = await taskStore.createTask({
      query: 'AI Agent 行业资讯',
      requestId: 'req_task_wiki',
    })

    await taskStore.writeItems(task.taskId, [
      {
        itemId: 'item_001',
        source: '36kr',
        sourceKey: '36kr.search',
        contentType: 'article',
        title: 'AI Agent 行业进入落地期',
        url: 'https://36kr.com/p/1234567890',
        author: '时氪分享',
        publishedAt: '2026-04-23',
        detailStatus: 'succeeded',
        transcript: null,
        articleContent: '这是文章正文内容',
        snippet: '这是文章摘要',
      },
    ])

    await taskStore.writeWikiArtifacts(task.taskId, {
      pages: [
        {
          title: 'Index',
          pageType: 'index',
          summary: 'Wiki entry page',
          relativePath: 'index.md',
          content: '# Index\n',
        },
        {
          title: 'Overview',
          pageType: 'overview',
          summary: 'High level summary',
          relativePath: 'overview.md',
          content: '# Overview\n',
        },
        {
          title: 'AI Agent',
          pageType: 'topic',
          summary: 'Cross-platform topic page',
          relativePath: 'topics/ai-agent.md',
          content: '# AI Agent\n',
        },
      ],
    })

    const wikiDir = join(dataDir, 'tasks', task.taskId, 'wiki')
    const files = (await readdir(wikiDir)).sort()
    const manifest = JSON.parse(await readFile(join(wikiDir, 'manifest.json'), 'utf8'))
    const detail = await taskStore.getTaskDetail(task.taskId)

    expect(files).toEqual([
      'index.md',
      'manifest.json',
      'overview.md',
      'topics',
    ])
    expect(manifest.entryPage.publicUrl).toBe(
      'https://smart-search.local/data/tasks/task_demo_wiki/wiki/index.md'
    )
    expect(manifest.pages).toEqual([
      expect.objectContaining({
        title: 'Index',
        pageType: 'index',
        publicUrl: 'https://smart-search.local/data/tasks/task_demo_wiki/wiki/index.md',
      }),
      expect.objectContaining({
        title: 'Overview',
        pageType: 'overview',
        publicUrl: 'https://smart-search.local/data/tasks/task_demo_wiki/wiki/overview.md',
      }),
      expect.objectContaining({
        title: 'AI Agent',
        pageType: 'topic',
        publicUrl: 'https://smart-search.local/data/tasks/task_demo_wiki/wiki/topics/ai-agent.md',
      }),
    ])
    expect(detail.wiki).toEqual({
      indexUrl: 'https://smart-search.local/data/tasks/task_demo_wiki/wiki/index.md',
      overviewUrl: 'https://smart-search.local/data/tasks/task_demo_wiki/wiki/overview.md',
      pageCount: 3,
      pages: [
        {
          title: 'Index',
          pageType: 'index',
          url: 'https://smart-search.local/data/tasks/task_demo_wiki/wiki/index.md',
        },
        {
          title: 'Overview',
          pageType: 'overview',
          url: 'https://smart-search.local/data/tasks/task_demo_wiki/wiki/overview.md',
        },
        {
          title: 'AI Agent',
          pageType: 'topic',
          url: 'https://smart-search.local/data/tasks/task_demo_wiki/wiki/topics/ai-agent.md',
        },
      ],
    })
    expect(detail.platforms).toEqual([
      {
        platform: '36kr',
        files: [
          {
            name: 'AI Agent 行业进入落地期.md',
            fileType: 'markdown',
            phase: null,
            url: 'https://smart-search.local/data/tasks/task_demo_wiki/36kr/AI%20Agent%20%E8%A1%8C%E4%B8%9A%E8%BF%9B%E5%85%A5%E8%90%BD%E5%9C%B0%E6%9C%9F.md',
          },
        ],
      },
    ])
    expect(detail).not.toHaveProperty('raw')
    expect(detail).not.toHaveProperty('wikiCompileError')
  })
})

test('task detail omits run artifacts and validation internals', async () => {
  await withTempDir(async (dataDir) => {
    const taskStore = createTaskStore({
      dataDir,
      publicBaseUrl: 'https://smart-search.local',
      generateTaskId: () => 'task_with_artifacts',
    })
    const task = await taskStore.createTask({
      query: 'AI Agent 行业资讯',
      requestId: 'req_artifacts',
    })

    await taskStore.writeRunArtifact(task.taskId, 'trace', [
      {
        eventId: 'evt_1',
        node: 'planner',
        status: 'completed',
      },
    ])
    await taskStore.writeRunArtifact(task.taskId, 'report', '# Demo Report\n', 'text')
    await taskStore.updateTask(task.taskId, (taskRecord) => {
      taskRecord.resultValidationAttempts = [
        {
          attempt: 1,
          decision: 'accept',
          satisfactionScore: 0.9,
        },
      ]
      taskRecord.traceEvents = [
        {
          eventId: 'evt_1',
          node: 'planner',
          status: 'completed',
        },
      ]
      return taskRecord
    })

    const detail = await taskStore.getTaskDetail(task.taskId)
    const runDirFiles = (await readdir(join(dataDir, 'tasks', task.taskId, 'run'))).sort()

    expect(runDirFiles).toEqual(['report.md', 'trace.json'])
    expect(detail).toEqual({
      taskId: task.taskId,
      query: 'AI Agent 行业资讯',
      status: 'queued',
      createdAt: task.createdAt,
      startedAt: null,
      finishedAt: null,
      dataReadyAt: null,
      reportStatus: 'pending',
      progress: {
        phase: 'queued',
        discoveryTotal: 0,
        discoveryDone: 0,
        detailTotal: 0,
        detailDone: 0,
        itemCount: 0,
      },
      activeNode: null,
      lastEventAt: task.createdAt,
      itemCount: 0,
      errorCount: 0,
      timing: {
        totalMs: null,
        dataReadyMs: null,
        wikiMs: null,
        nodes: [
          {
            node: 'planner',
            attempt: null,
            status: 'completed',
            durationMs: null,
          },
        ],
      },
      items: [],
      platforms: [],
      wiki: {
        indexUrl: null,
        overviewUrl: null,
        pageCount: 0,
        pages: [],
      },
    })
  })
})

test('task detail exposes data-ready and wiki timing fields', async () => {
  await withTempDir(async (dataDir) => {
    const taskStore = createTaskStore({
      dataDir,
      generateTaskId: () => 'task_timing_fields',
    })
    const task = await taskStore.createTask({
      query: 'AI Agent 行业资讯',
      requestId: 'req_timing_fields',
    })

    await taskStore.updateTask(task.taskId, (taskRecord) => {
      taskRecord.startedAt = '2026-05-06T01:00:00.000Z'
      taskRecord.dataReadyAt = '2026-05-06T01:03:00.000Z'
      taskRecord.finishedAt = '2026-05-06T01:05:30.000Z'
      taskRecord.reportStatus = 'completed'
      taskRecord.traceEvents = [
        {
          node: 'runDetail',
          attempt: null,
          status: 'completed',
          durationMs: 120000,
        },
        {
          node: 'compileWiki',
          attempt: null,
          status: 'completed',
          durationMs: 150000,
        },
      ]
      return taskRecord
    })

    const detail = await taskStore.getTaskDetail(task.taskId)
    const summary = await taskStore.getTaskSummary(task.taskId)

    expect(summary.dataReadyAt).toBe('2026-05-06T01:03:00.000Z')
    expect(summary.reportStatus).toBe('completed')
    expect(detail.dataReadyAt).toBe('2026-05-06T01:03:00.000Z')
    expect(detail.reportStatus).toBe('completed')
    expect(detail.timing).toEqual({
      totalMs: 330000,
      dataReadyMs: 180000,
      wikiMs: 150000,
      nodes: [
        {
          node: 'runDetail',
          attempt: null,
          status: 'completed',
          durationMs: 120000,
        },
        {
          node: 'compileWiki',
          attempt: null,
          status: 'completed',
          durationMs: 150000,
        },
      ],
    })
  })
})

test('task store lists recent workspace tasks with wiki metadata first', async () => {
  await withTempDir(async (dataDir) => {
    const taskIds = ['task_recent_old', 'task_recent_new']
    let cursor = 0
    const taskStore = createTaskStore({
      dataDir,
      publicBaseUrl: 'https://smart-search.local',
      generateTaskId: () => taskIds[cursor++],
    })
    const oldTask = await taskStore.createTask({
      query: '旧任务',
      requestId: 'req_old',
    })
    const newTask = await taskStore.createTask({
      query: '新任务',
      requestId: 'req_new',
    })

    await taskStore.updateTask(oldTask.taskId, (taskRecord) => {
      taskRecord.status = 'completed_with_errors'
      taskRecord.finishedAt = '2026-04-29T09:00:00.000Z'
      taskRecord.itemIndex = [{ itemId: 'item_old', source: 'demo' }]
      taskRecord.errors = [{ code: 'DEMO_ERROR', message: 'old error' }]
      return taskRecord
    })
    await taskStore.updateTask(newTask.taskId, (taskRecord) => {
      taskRecord.status = 'completed'
      taskRecord.startedAt = '2026-04-30T08:50:00.000Z'
      taskRecord.finishedAt = '2026-04-30T09:00:00.000Z'
      taskRecord.dataReadyAt = '2026-04-30T08:55:00.000Z'
      taskRecord.reportStatus = 'completed'
      taskRecord.itemIndex = [
        { itemId: 'item_new_1', source: 'demo' },
        { itemId: 'item_new_2', source: 'demo' },
      ]
      return taskRecord
    })
    await taskStore.writeWikiArtifacts(oldTask.taskId, {
      pages: [
        {
          title: 'Old Index',
          pageType: 'index',
          summary: '旧任务摘要',
          relativePath: 'index.md',
          content: '# Old\n',
        },
      ],
    })
    await taskStore.writeWikiArtifacts(newTask.taskId, {
      pages: [
        {
          title: 'New Index',
          pageType: 'index',
          summary: '新任务摘要',
          relativePath: 'index.md',
          content: '# New\n',
        },
      ],
    })

    const recentTasks = await taskStore.listRecentTasks({ limit: 1 })

    expect(recentTasks).toEqual([
      {
        taskId: newTask.taskId,
        query: '新任务',
        status: 'completed',
        createdAt: newTask.createdAt,
        finishedAt: '2026-04-30T09:00:00.000Z',
        dataReadyAt: '2026-04-30T08:55:00.000Z',
        reportStatus: 'completed',
        itemCount: 2,
        errorCount: 0,
        timing: {
          totalMs: 600000,
          dataReadyMs: 300000,
          wikiMs: 300000,
          nodes: [],
        },
        wiki: {
          pageCount: 1,
          indexUrl: 'https://smart-search.local/data/tasks/task_recent_new/wiki/index.md',
        },
      },
    ])
  })
})

test('task store returns full command output by command id', async () => {
  await withTempDir(async (dataDir) => {
    const taskStore = createTaskStore({
      dataDir,
      generateTaskId: () => 'task_command_detail',
    })
    const task = await taskStore.createTask({
      query: 'AI Agent 命令详情',
      requestId: 'req_command_detail',
    })

    await taskStore.updateTask(task.taskId, (taskRecord) => {
      taskRecord.discoveryCommands = [
        {
          commandId: 'cmd_discovery_001',
          phase: 'discovery',
          source: 'google',
          sourceKey: 'google.search',
          keyword: 'AI Agent',
          targetRef: null,
          status: 'succeeded',
          argv: ['opencli', 'google', 'search', 'AI Agent', '-f', 'json'],
          exitCode: 0,
          durationMs: 1234,
          stdout: '[{"title":"AI Agent"}]',
          stderr: '',
        },
      ]
      taskRecord.detailCommands = [
        {
          commandId: 'cmd_detail_001',
          phase: 'detail',
          source: 'google',
          sourceKey: 'web.read',
          keyword: null,
          targetRef: 'https://example.com/agent',
          status: 'failed',
          argv: ['opencli', 'web', 'read', 'https://example.com/agent'],
          exitCode: 1,
          durationMs: 4321,
          stdout: '',
          stderr: 'read failed',
        },
      ]
      return taskRecord
    })

    const command = await taskStore.getCommandDetail(task.taskId, 'cmd_detail_001')
    const missingCommand = await taskStore.getCommandDetail(task.taskId, 'cmd_missing')

    expect(command).toEqual({
      taskId: task.taskId,
      commandId: 'cmd_detail_001',
      phase: 'detail',
      source: 'google',
      sourceKey: 'web.read',
      keyword: null,
      targetRef: 'https://example.com/agent',
      status: 'failed',
      argv: ['opencli', 'web', 'read', 'https://example.com/agent'],
      exitCode: 1,
      durationMs: 4321,
      stdout: '',
      stderr: 'read failed',
    })
    expect(missingCommand).toBeNull()
  })
})

test('task store builds a final answer from wiki summaries and run metrics', async () => {
  await withTempDir(async (dataDir) => {
    const taskStore = createTaskStore({
      dataDir,
      publicBaseUrl: 'https://smart-search.local',
      generateTaskId: () => 'task_final_answer',
    })
    const task = await taskStore.createTask({
      query: '帮我整理 AI 视频生成工具',
      requestId: 'req_final_answer',
    })

    await taskStore.updateTask(task.taskId, (taskRecord) => {
      taskRecord.status = 'completed_with_errors'
      taskRecord.finishedAt = '2026-04-30T10:00:00.000Z'
      taskRecord.itemIndex = [
        {
          itemId: 'item_001',
          source: 'google',
          sourceKey: 'google.search',
          title: 'AI video generators list',
          url: 'https://example.com/tools',
          detailStatus: 'fetched',
        },
      ]
      taskRecord.errors = [{ code: 'DEMO_ERROR', message: 'Some source failed' }]
      return taskRecord
    })
    await taskStore.writeWikiArtifacts(task.taskId, {
      pages: [
        {
          title: 'Knowledge Wiki',
          pageType: 'index',
          summary: '入口页摘要',
          relativePath: 'index.md',
          content: '# Index\n',
        },
        {
          title: 'AI video generation tools category',
          pageType: 'concept',
          summary: 'The directory includes text-to-video, avatar video, editing, Runway, Pika, Synthesia, Sora, Kling AI, and Veo 3.',
          relativePath: 'concepts/ai-video-generation-tools.md',
          content: '# Tools\n',
        },
      ],
    })
    await taskStore.writeRunArtifact(task.taskId, 'score', {
      itemCount: 1,
      errorCount: 1,
      satisfactionScore: 0.72,
      coverageScore: 0.64,
    })

    const finalAnswer = await taskStore.getFinalAnswer(task.taskId)

    expect(finalAnswer).toEqual({
      taskId: task.taskId,
      status: 'completed_with_errors',
      summary: '已完成调研并生成最终回答：帮我整理 AI 视频生成工具。当前任务产出 1 条有效证据、2 个 Wiki 页面，执行中记录 1 个错误或重试。',
      highlights: [
        {
          title: 'AI video generation tools category',
          summary: 'The directory includes text-to-video, avatar video, editing, Runway, Pika, Synthesia, Sora, Kling AI, and Veo 3.',
          url: 'https://smart-search.local/data/tasks/task_final_answer/wiki/concepts/ai-video-generation-tools.md',
        },
      ],
      metrics: {
        itemCount: 1,
        errorCount: 1,
        wikiPageCount: 2,
        satisfactionScore: 0.72,
        coverageScore: 0.64,
      },
      links: [
        {
          label: '打开 Wiki 总览',
          url: 'https://smart-search.local/data/tasks/task_final_answer/wiki/index.md',
        },
      ],
    })
  })
})
