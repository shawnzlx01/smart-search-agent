import { expect, test } from 'bun:test'
import { access, mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createTaskStore } from '../src/lib/task-store.js'
import { createWorkflowRunner } from '../src/agents/workflow.js'
import { createSourceCatalog } from '../src/lib/source-catalog.js'

async function withTempDir(run) {
  const dir = await mkdtemp(join(tmpdir(), 'smart-search-agent-workflow-'))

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

test('workflow retries planning once and writes platform summary json and markdown files', async () => {
  await withTempDir(async (dataDir) => {
    const plannerCalls = []
    const evaluatorCalls = []
    const wikiCompilerCalls = []
    const capturedLogs = []
    const originalConsoleLog = console.log
    const taskStore = createTaskStore({
      dataDir,
      publicBaseUrl: 'https://smart-search.local',
      generateTaskId: () => 'task_demo_workflow',
    })
    const taskRecord = await taskStore.createTask({
      query: 'AI Agent 行业资讯',
      requestId: 'req_workflow',
    })
    const workflowRunner = createWorkflowRunner({
      taskStore,
      sourceCatalog: createSourceCatalog(),
      planner: {
        async plan({ feedback, attempt }) {
          plannerCalls.push({ feedback, attempt })

          if (attempt === 1) {
            return {
              focusTopic: 'AI Agent',
              keywords: ['AI Agent 讨论'],
              sourcePlans: [
                {
                  sourceKey: 'weibo.search',
                  keywords: ['AI Agent 讨论'],
                  discoveryLimit: 1,
                },
              ],
            }
          }

          return {
            focusTopic: 'AI Agent',
            keywords: ['AI Agent 文章'],
            sourcePlans: [
              {
                sourceKey: '36kr.search',
                keywords: ['AI Agent 文章'],
                discoveryLimit: 1,
              },
            ],
          }
        },
      },
      evaluator: {
        async evaluate({ plan, attempt, taskId, requestId }) {
          evaluatorCalls.push({ plan, attempt, taskId, requestId })

          if (attempt === 1) {
            return {
              isMatch: false,
              score: 0.42,
              problems: ['source 不匹配'],
              keywordAdvice: ['补充资讯导向关键词'],
              sourceAdvice: ['改用 36kr'],
              retryReason: '需要技术资讯源',
            }
          }

          return {
            isMatch: true,
            score: 0.91,
            problems: [],
            keywordAdvice: [],
            sourceAdvice: [],
            retryReason: '',
          }
        },
      },
      commandExecutor: {
        async execute(command) {
          if (command.phase === 'discovery') {
            return {
              stdout: JSON.stringify([
                {
                  rank: 1,
                  title: 'AI Agent 行业进入落地期',
                  date: '2026-04-23',
                  url: 'https://36kr.com/p/1234567890',
                },
              ]),
              stderr: '',
              exitCode: 0,
            }
          }

          return {
            stdout: JSON.stringify([
              { field: 'title', value: 'AI Agent 行业进入落地期' },
              { field: 'author', value: '时氪分享' },
              { field: 'date', value: '2026-04-23 11:13' },
              { field: 'url', value: 'https://36kr.com/p/1234567890' },
              { field: 'body', value: '这是文章正文内容' },
            ]),
            stderr: '',
            exitCode: 0,
          }
        },
      },
      wikiCompiler: {
        async compile({ query, items, plan }) {
          wikiCompilerCalls.push({ query, items, plan })

          return {
            evidence: [
              {
                evidenceId: 'E1',
                title: 'AI Agent 行业进入落地期',
                source: '36kr',
                sourceKey: '36kr.search',
                url: 'https://36kr.com/p/1234567890',
                publishedAt: '2026-04-23 11:13',
                snippet: '这是文章正文内容',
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
                title: 'AI Agent 行业',
                pageType: 'topic',
                summary: 'Cross-platform topic page',
                relativePath: 'topics/ai-agent.md',
                content: '# AI Agent 行业\n',
              },
              {
                title: '36kr',
                pageType: 'platform',
                summary: 'Platform summary',
                relativePath: 'platforms/36kr.md',
                content: '# 36kr\n',
              },
            ],
          }
        },
      },
    })

    console.log = (...args) => {
      capturedLogs.push(args.join(' '))
    }

    try {
      await workflowRunner.runTask(taskRecord.taskId)
    } finally {
      console.log = originalConsoleLog
    }

    const nextTaskRecord = await taskStore.getTask(taskRecord.taskId)
    const taskDir = join(dataDir, 'tasks', taskRecord.taskId)
    const taskEntries = (await readdir(taskDir)).sort()
    const discoveryRuns = JSON.parse(await readFile(join(taskDir, '36kr', 'discovery.json'), 'utf8'))
    const detailRuns = JSON.parse(await readFile(join(taskDir, '36kr', 'detail.json'), 'utf8'))
    const articleMarkdown = await readFile(join(taskDir, '36kr', 'AI Agent 行业进入落地期.md'), 'utf8')
    const manifest = JSON.parse(await readFile(join(taskDir, 'wiki', 'manifest.json'), 'utf8'))
    const workflowLogs = capturedLogs
      .map((entry) => JSON.parse(entry))
      .filter((entry) => entry.message?.startsWith('workflow_'))

    expect(plannerCalls).toHaveLength(2)
    expect(evaluatorCalls).toHaveLength(2)
    expect(evaluatorCalls).toEqual([
      expect.objectContaining({
        attempt: 1,
        taskId: 'task_demo_workflow',
        requestId: 'req_workflow',
      }),
      expect.objectContaining({
        attempt: 2,
        taskId: 'task_demo_workflow',
        requestId: 'req_workflow',
      }),
    ])
    expect(wikiCompilerCalls).toHaveLength(1)
    expect(nextTaskRecord.status).toBe('completed')
    expect(nextTaskRecord.retryCount).toBe(1)
    expect(nextTaskRecord.activePlan).toEqual({
      focusTopic: 'AI Agent',
      keywords: ['AI Agent 文章'],
      sourcePlans: [
        {
          sourceKey: '36kr.search',
          keywords: ['AI Agent 文章'],
          discoveryLimit: 1,
        },
      ],
    })
    expect(nextTaskRecord.discoveryCommands).toHaveLength(1)
    expect(nextTaskRecord.detailCommands).toHaveLength(1)
    expect(nextTaskRecord.itemIndex).toHaveLength(1)
    expect(nextTaskRecord.progress).toEqual({
      phase: 'completed',
      discoveryTotal: 1,
      discoveryDone: 1,
      detailTotal: 1,
      detailDone: 1,
      itemCount: 1,
    })
    expect(nextTaskRecord.activeNode).toBeNull()
    expect(nextTaskRecord.lastEventAt).toBeTruthy()
    expect(nextTaskRecord.nodeHistory.map((entry) => entry.node)).toEqual([
      'planner',
      'evaluator',
      'planner',
      'evaluator',
      'buildDiscoveryCommands',
      'runDiscovery',
      'buildDetailCommands',
      'runDetail',
      'compileWiki',
    ])
    expect(taskEntries).toEqual(['36kr', 'task.json', 'wiki'])
    expect(discoveryRuns).toHaveLength(1)
    expect(discoveryRuns[0]).toEqual(
      expect.objectContaining({
        phase: 'discovery',
        source: '36kr',
        sourceKey: '36kr.search',
        status: 'succeeded',
      })
    )
    expect(detailRuns).toHaveLength(1)
    expect(detailRuns[0]).toEqual(
      expect.objectContaining({
        phase: 'detail',
        source: '36kr',
        sourceKey: '36kr.article',
        status: 'succeeded',
      })
    )
    expect(articleMarkdown).toContain('# AI Agent 行业进入落地期')
    expect(articleMarkdown).toContain('- 平台: 36kr')
    expect(articleMarkdown).toContain('- URL: https://36kr.com/p/1234567890')
    expect(articleMarkdown).toContain('## 内容')
    expect(articleMarkdown).toContain('这是文章正文内容')
    expect(manifest.entryPage.publicUrl).toBe(
      'https://smart-search.local/data/tasks/task_demo_workflow/wiki/index.md'
    )
    expect(await exists(join(taskDir, 'commands'))).toBe(false)
    expect(await exists(join(taskDir, 'items'))).toBe(false)
    expect(
      workflowLogs.some(
        (entry) =>
          entry.message === 'workflow_started' &&
          entry.taskId === taskRecord.taskId &&
          entry.requestId === 'req_workflow'
      )
    ).toBe(true)
    expect(
      workflowLogs.some(
        (entry) =>
          entry.message === 'workflow_node_started' &&
          entry.node === 'planner' &&
          entry.attempt === 1
      )
    ).toBe(true)
    expect(
      workflowLogs.some(
        (entry) =>
          entry.message === 'workflow_node_completed' &&
          entry.node === 'planner' &&
          entry.output?.focusTopic === 'AI Agent'
      )
    ).toBe(true)
    expect(
      workflowLogs.some(
        (entry) =>
          entry.message === 'workflow_node_completed' &&
          entry.node === 'evaluator' &&
          entry.output?.isMatch === false &&
          entry.output?.retryReason === '需要技术资讯源'
      )
    ).toBe(true)
    expect(
      workflowLogs.some(
        (entry) =>
          entry.message === 'workflow_command_completed' &&
          entry.phase === 'discovery' &&
          entry.status === 'succeeded' &&
          entry.sourceKey === '36kr.search'
      )
    ).toBe(true)
    expect(
      workflowLogs.some(
        (entry) =>
          entry.message === 'workflow_node_completed' &&
          entry.node === 'runDetail' &&
          entry.output?.itemCount === 1 &&
          entry.output?.finalStatus === 'completed'
      )
    ).toBe(true)
    expect(
      workflowLogs.some(
        (entry) =>
          entry.message === 'workflow_node_completed' &&
          entry.node === 'compileWiki' &&
          entry.output?.pageCount === 4 &&
          entry.output?.indexUrl ===
            'https://smart-search.local/data/tasks/task_demo_workflow/wiki/index.md'
      )
    ).toBe(true)
    expect(
      workflowLogs.some(
        (entry) =>
          entry.message === 'workflow_completed' &&
          entry.finalStatus === 'completed' &&
          entry.itemCount === 1
      )
    ).toBe(true)
  })
})

test('workflow passes task and request metadata to evaluator', async () => {
  await withTempDir(async (dataDir) => {
    const evaluatorCalls = []
    const taskStore = createTaskStore({
      dataDir,
      generateTaskId: () => 'task_demo_eval_metadata',
    })
    const taskRecord = await taskStore.createTask({
      query: 'AI Agent 行业资讯',
      requestId: 'req_eval_metadata',
    })
    const workflowRunner = createWorkflowRunner({
      taskStore,
      sourceCatalog: createSourceCatalog(),
      planner: {
        async plan() {
          return {
            focusTopic: 'AI Agent',
            keywords: ['AI Agent 文章'],
            sourcePlans: [
              {
                sourceKey: '36kr.search',
                keywords: ['AI Agent 文章'],
                discoveryLimit: 1,
              },
            ],
          }
        },
      },
      evaluator: {
        async evaluate(input) {
          evaluatorCalls.push(input)

          return {
            isMatch: true,
            score: 0.93,
            problems: [],
            keywordAdvice: [],
            sourceAdvice: [],
            retryReason: '',
          }
        },
      },
      commandExecutor: {
        async execute(command) {
          if (command.phase === 'discovery') {
            return {
              stdout: JSON.stringify([
                {
                  rank: 1,
                  title: 'AI Agent 行业进入落地期',
                  date: '2026-04-23',
                  url: 'https://36kr.com/p/1234567890',
                },
              ]),
              stderr: '',
              exitCode: 0,
            }
          }

          return {
            stdout: JSON.stringify([
              { field: 'title', value: 'AI Agent 行业进入落地期' },
              { field: 'author', value: '时氪分享' },
              { field: 'date', value: '2026-04-23 11:13' },
              { field: 'url', value: 'https://36kr.com/p/1234567890' },
              { field: 'body', value: '这是文章正文内容' },
            ]),
            stderr: '',
            exitCode: 0,
          }
        },
      },
      wikiCompiler: {
        async compile() {
          return {
            evidence: [
              {
                evidenceId: 'E1',
                title: 'AI Agent 行业进入落地期',
                source: '36kr',
                sourceKey: '36kr.search',
                url: 'https://36kr.com/p/1234567890',
                publishedAt: '2026-04-23 11:13',
                snippet: '这是文章正文内容',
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
            ],
          }
        },
      },
    })

    await workflowRunner.runTask(taskRecord.taskId)

    expect(evaluatorCalls).toEqual([
      expect.objectContaining({
        query: 'AI Agent 行业资讯',
        attempt: 1,
        taskId: 'task_demo_eval_metadata',
        requestId: 'req_eval_metadata',
        plan: expect.objectContaining({
          focusTopic: 'AI Agent',
        }),
      }),
    ])
  })
})

test('workflow keeps raw artifacts and marks completed_with_errors when wiki compilation fails', async () => {
  await withTempDir(async (dataDir) => {
    const taskStore = createTaskStore({
      dataDir,
      publicBaseUrl: 'https://smart-search.local',
      generateTaskId: () => 'task_demo_wiki_fail',
    })
    const taskRecord = await taskStore.createTask({
      query: 'AI Agent 行业资讯',
      requestId: 'req_wiki_fail',
    })
    const workflowRunner = createWorkflowRunner({
      taskStore,
      sourceCatalog: createSourceCatalog(),
      planner: {
        async plan() {
          return {
            focusTopic: 'AI Agent',
            keywords: ['AI Agent 文章'],
            sourcePlans: [
              {
                sourceKey: '36kr.search',
                keywords: ['AI Agent 文章'],
                discoveryLimit: 1,
              },
            ],
          }
        },
      },
      evaluator: {
        async evaluate() {
          return {
            isMatch: true,
            score: 0.91,
            problems: [],
            keywordAdvice: [],
            sourceAdvice: [],
            retryReason: '',
          }
        },
      },
      commandExecutor: {
        async execute(command) {
          if (command.phase === 'discovery') {
            return {
              stdout: JSON.stringify([
                {
                  rank: 1,
                  title: 'AI Agent 行业进入落地期',
                  date: '2026-04-23',
                  url: 'https://36kr.com/p/1234567890',
                },
              ]),
              stderr: '',
              exitCode: 0,
            }
          }

          return {
            stdout: JSON.stringify([
              { field: 'title', value: 'AI Agent 行业进入落地期' },
              { field: 'author', value: '时氪分享' },
              { field: 'date', value: '2026-04-23 11:13' },
              { field: 'url', value: 'https://36kr.com/p/1234567890' },
              { field: 'body', value: '这是文章正文内容' },
            ]),
            stderr: '',
            exitCode: 0,
          }
        },
      },
      wikiCompiler: {
        async compile() {
          throw new Error('Wiki compiler crashed')
        },
      },
    })

    await workflowRunner.runTask(taskRecord.taskId)

    const nextTaskRecord = await taskStore.getTask(taskRecord.taskId)
    const detail = await taskStore.getTaskDetail(taskRecord.taskId)
    const taskDir = join(dataDir, 'tasks', taskRecord.taskId)

    expect(nextTaskRecord.status).toBe('completed_with_errors')
    expect(nextTaskRecord.errors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: 'WIKI_COMPILE_FAILED',
          message: 'Wiki compiler crashed',
        }),
      ])
    )
    expect(nextTaskRecord.nodeHistory).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          node: 'compileWiki',
          status: 'failed',
        }),
      ])
    )
    expect(detail.wiki.indexUrl).toBeNull()
    expect(detail.wikiCompileError).toEqual(
      expect.objectContaining({
        code: 'WIKI_COMPILE_FAILED',
        message: 'Wiki compiler crashed',
      })
    )
    expect(detail.raw.pages).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          platform: '36kr',
          fileType: 'markdown',
        }),
      ])
    )
    expect(await exists(join(taskDir, '36kr', 'AI Agent 行业进入落地期.md'))).toBe(true)
    expect(await exists(join(taskDir, 'wiki', 'manifest.json'))).toBe(false)
  })
})

test('workflow writes youtube transcript markdown from transcript content', async () => {
  await withTempDir(async (dataDir) => {
    const taskStore = createTaskStore({
      dataDir,
      generateTaskId: () => 'task_demo_youtube',
    })
    const taskRecord = await taskStore.createTask({
      query: 'AI Agent 视频',
      requestId: 'req_youtube',
    })
    const workflowRunner = createWorkflowRunner({
      taskStore,
      sourceCatalog: createSourceCatalog(),
      planner: {
        async plan() {
          return {
            focusTopic: 'AI Agent',
            keywords: ['AI Agent 视频'],
            sourcePlans: [
              {
                sourceKey: 'youtube.search',
                keywords: ['AI Agent 视频'],
                discoveryLimit: 1,
              },
            ],
          }
        },
      },
      evaluator: {
        async evaluate() {
          return {
            isMatch: true,
            score: 0.93,
            problems: [],
            keywordAdvice: [],
            sourceAdvice: [],
            retryReason: '',
          }
        },
      },
      commandExecutor: {
        async execute(command) {
          if (command.phase === 'discovery') {
            return {
              stdout: JSON.stringify([
                {
                  rank: 1,
                  title: 'AI Agent Demo 视频',
                  url: 'https://youtube.com/watch?v=demo',
                  channel: 'OpenAI',
                  published: '2026-04-23',
                },
              ]),
              stderr: '',
              exitCode: 0,
            }
          }

          if (command.sourceKey === 'youtube.video') {
            return {
              stdout: JSON.stringify([
                { field: 'title', value: 'AI Agent Demo 视频' },
                { field: 'url', value: 'https://youtube.com/watch?v=demo' },
                { field: 'channel', value: 'OpenAI' },
                { field: 'published', value: '2026-04-23' },
                { field: 'description', value: '这是视频简介，不应该作为正文优先使用' },
              ]),
              stderr: '',
              exitCode: 0,
            }
          }

          return {
            stdout: JSON.stringify([
              { field: 'transcript', value: '第一段字幕\n第二段字幕' },
            ]),
            stderr: '',
            exitCode: 0,
          }
        },
      },
      wikiCompiler: {
        async compile() {
          return {
            evidence: [
              {
                evidenceId: 'E1',
                title: 'AI Agent 行业进入落地期',
                source: '36kr',
                sourceKey: '36kr.search',
                url: 'https://36kr.com/p/1234567890',
                publishedAt: '2026-04-23 11:13',
                snippet: '这是文章正文内容',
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
            ],
          }
        },
      },
    })

    await workflowRunner.runTask(taskRecord.taskId)

    const taskDir = join(dataDir, 'tasks', taskRecord.taskId)
    const detailRuns = JSON.parse(await readFile(join(taskDir, 'youtube', 'detail.json'), 'utf8'))
    const markdown = await readFile(join(taskDir, 'youtube', 'AI Agent Demo 视频.md'), 'utf8')

    expect(detailRuns).toHaveLength(2)
    expect(detailRuns.map((entry) => entry.sourceKey).sort()).toEqual([
      'youtube.transcript',
      'youtube.video',
    ])
    expect(markdown).toContain('第一段字幕\n第二段字幕')
    expect(markdown).not.toContain('这是视频简介，不应该作为正文优先使用')
  })
})

test('workflow continues discovery when evaluator times out', async () => {
  await withTempDir(async (dataDir) => {
    const taskStore = createTaskStore({
      dataDir,
      generateTaskId: () => 'task_demo_eval_timeout',
    })
    const taskRecord = await taskStore.createTask({
      query: 'AI Agent 行业资讯',
      requestId: 'req_eval_timeout',
    })
    const workflowRunner = createWorkflowRunner({
      taskStore,
      sourceCatalog: createSourceCatalog(),
      planner: {
        async plan() {
          return {
            focusTopic: 'AI Agent',
            keywords: ['AI Agent 文章'],
            sourcePlans: [
              {
                sourceKey: '36kr.search',
                keywords: ['AI Agent 文章'],
                discoveryLimit: 1,
              },
            ],
          }
        },
      },
      evaluator: {
        async evaluate() {
          const error = new Error('Evaluator timed out')
          error.code = 'EVALUATOR_TIMEOUT'
          throw error
        },
      },
      commandExecutor: {
        async execute(command) {
          if (command.phase === 'discovery') {
            return {
              stdout: JSON.stringify([
                {
                  rank: 1,
                  title: 'AI Agent 行业进入落地期',
                  date: '2026-04-23',
                  url: 'https://36kr.com/p/1234567890',
                },
              ]),
              stderr: '',
              exitCode: 0,
            }
          }

          return {
            stdout: JSON.stringify([
              { field: 'title', value: 'AI Agent 行业进入落地期' },
              { field: 'author', value: '时氪分享' },
              { field: 'date', value: '2026-04-23 11:13' },
              { field: 'url', value: 'https://36kr.com/p/1234567890' },
              { field: 'body', value: '这是文章正文内容' },
            ]),
            stderr: '',
            exitCode: 0,
          }
        },
      },
      wikiCompiler: {
        async compile() {
          return {
            evidence: [
              {
                evidenceId: 'E1',
                title: 'AI Agent 行业进入落地期',
                source: '36kr',
                sourceKey: '36kr.search',
                url: 'https://36kr.com/p/1234567890',
                publishedAt: '2026-04-23 11:13',
                snippet: '这是文章正文内容',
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
            ],
          }
        },
      },
    })

    await workflowRunner.runTask(taskRecord.taskId)

    const nextTaskRecord = await taskStore.getTask(taskRecord.taskId)

    expect(nextTaskRecord.status).toBe('completed_with_errors')
    expect(nextTaskRecord.progress.phase).toBe('completed_with_errors')
    expect(nextTaskRecord.progress.itemCount).toBe(1)
    expect(nextTaskRecord.evaluationAttempts).toEqual([
      expect.objectContaining({
        attempt: 1,
        timedOut: true,
        errorCode: 'EVALUATOR_TIMEOUT',
      }),
    ])
    expect(nextTaskRecord.errors).toEqual([
      expect.objectContaining({
        code: 'EVALUATOR_TIMEOUT',
      }),
    ])
    expect(nextTaskRecord.nodeHistory).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          node: 'evaluator',
          status: 'timed_out',
        }),
        expect.objectContaining({
          node: 'runDetail',
          status: 'completed',
        }),
      ])
    )
    expect(nextTaskRecord.activeNode).toBeNull()
  })
})

test('workflow fails the task when planner times out', async () => {
  await withTempDir(async (dataDir) => {
    const taskStore = createTaskStore({
      dataDir,
      generateTaskId: () => 'task_demo_planner_timeout',
    })
    const taskRecord = await taskStore.createTask({
      query: 'AI Agent 行业资讯',
      requestId: 'req_planner_timeout',
    })
    const workflowRunner = createWorkflowRunner({
      taskStore,
      sourceCatalog: createSourceCatalog(),
      planner: {
        async plan() {
          const error = new Error('Planner timed out')
          error.code = 'PLANNER_TIMEOUT'
          throw error
        },
      },
      evaluator: {
        async evaluate() {
          throw new Error('not used')
        },
      },
      commandExecutor: {
        async execute() {
          throw new Error('not used')
        },
      },
    })
    let error = null

    try {
      await workflowRunner.runTask(taskRecord.taskId)
    } catch (caught) {
      error = caught
    }

    const nextTaskRecord = await taskStore.getTask(taskRecord.taskId)

    expect(error).toBeTruthy()
    expect(error.code).toBe('PLANNER_TIMEOUT')
    expect(nextTaskRecord.status).toBe('failed')
    expect(nextTaskRecord.progress.phase).toBe('failed')
    expect(nextTaskRecord.errors).toEqual([
      expect.objectContaining({
        code: 'PLANNER_TIMEOUT',
      }),
    ])
    expect(nextTaskRecord.nodeHistory).toEqual([
      expect.objectContaining({
        node: 'planner',
        status: 'timed_out',
      }),
    ])
  })
})
