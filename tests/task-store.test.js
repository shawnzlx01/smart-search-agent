import { expect, test } from 'bun:test'
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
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

test('task summary and detail normalize execution tracking fields', async () => {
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
    expect(detail.nodeHistory).toEqual([])
    expect(detail.activeNode).toBeNull()
    expect(detail.lastEventAt).toBe(task.createdAt)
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
      evidence: [
        {
          evidenceId: 'E1',
          title: 'AI Agent 行业进入落地期',
          source: '36kr',
          sourceKey: '36kr.search',
          url: 'https://36kr.com/p/1234567890',
          publishedAt: '2026-04-23',
          snippet: '这是文章摘要',
          content: '这是文章正文内容',
        },
      ],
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
    const evidence = JSON.parse(await readFile(join(wikiDir, 'evidence.json'), 'utf8'))
    const detail = await taskStore.getTaskDetail(task.taskId)

    expect(files).toEqual([
      'evidence.json',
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
    expect(evidence).toEqual([
      expect.objectContaining({
        evidenceId: 'E1',
        source: '36kr',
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
    expect(detail.raw).toEqual({
      pages: [
        {
          platform: '36kr',
          fileType: 'markdown',
          url: 'https://smart-search.local/data/tasks/task_demo_wiki/36kr/AI%20Agent%20%E8%A1%8C%E4%B8%9A%E8%BF%9B%E5%85%A5%E8%90%BD%E5%9C%B0%E6%9C%9F.md',
        },
      ],
    })
    expect(detail.wikiCompileError).toBeNull()
  })
})
