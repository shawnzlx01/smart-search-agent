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
