import { expect, test } from 'bun:test'
import { access, mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createTaskStore } from '../src/lib/task-store.js'
import { createWorkflowRunner as createWorkflowRunnerImpl } from '../src/agents/workflow.js'
import { createSourceCatalog } from '../src/lib/source-catalog.js'
import { createTaskEventHub } from '../src/lib/task-events.js'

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

function createAcceptingResultValidator(overrides = {}) {
  return {
    async validate({ attempt, taskId, requestId }) {
      return {
        isSatisfied: true,
        satisfactionScore: 0.92,
        coverageScore: 0.88,
        missingAspects: [],
        sourceGaps: [],
        retryKeywords: [],
        retrySourceAdvice: [],
        retryReason: '',
        decision: 'accept',
        validatorStage: 'test',
        attempt,
        taskId,
        requestId,
        ...overrides,
      }
    },
  }
}

function createWorkflowRunner(options) {
  return createWorkflowRunnerImpl({
    wikiCompileEnabled: true,
    ...options,
  })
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
      resultValidator: {
        async validate({ attempt, taskId, requestId }) {
          return {
            isSatisfied: true,
            satisfactionScore: 0.92,
            coverageScore: 0.88,
            missingAspects: [],
            sourceGaps: [],
            retryKeywords: [],
            retrySourceAdvice: [],
            retryReason: '',
            decision: 'accept',
            validatorStage: 'test',
            attempt,
            taskId,
            requestId,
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
              { field: 'body', value: 'AI Agent 行业资讯 文章 这是文章正文内容 '.repeat(5) },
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
    const runDirFiles = (await readdir(join(taskDir, 'run'))).sort()
    const agentLog = JSON.parse(await readFile(join(taskDir, 'run', 'agent-log.json'), 'utf8'))
    const agentDispatchLogs = capturedLogs.filter((entry) => entry.startsWith('agent '))
    const detailLogs = capturedLogs.filter(
      (entry) =>
        entry.includes('workflow_') ||
        entry.includes('workflow_command_completed') ||
        entry.includes('evaluator_model_') ||
        entry.includes('wiki_compile_') ||
        entry.trim().startsWith('{')
    )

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
    expect(nextTaskRecord.resultValidationAttempts).toEqual([
      expect.objectContaining({
        attempt: 1,
        decision: 'accept',
        satisfactionScore: 0.92,
      }),
    ])
    expect(nextTaskRecord.traceEvents.map((entry) => entry.node)).toEqual(
      expect.arrayContaining(['planner', 'evaluator', 'resultValidator'])
    )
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
      'resultValidator',
      'compileWiki',
    ])
    expect(taskEntries).toEqual(['36kr', 'run', 'task.json', 'wiki'])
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
    expect(runDirFiles).toEqual(['agent-log.json'])
    expect(agentLog).toEqual(
      expect.objectContaining({
        taskId: taskRecord.taskId,
        query: 'AI Agent 行业资讯',
        status: 'completed',
      })
    )
    expect(agentLog.plannerAttempts.at(-1)).toEqual(
      expect.objectContaining({
        focusTopic: 'AI Agent',
        keywords: ['AI Agent 文章'],
      })
    )
    expect(agentLog.evaluatorAttempts[0]).toEqual(
      expect.objectContaining({
        decision: 'reject',
        retryReason: '需要技术资讯源',
        problems: ['source 不匹配'],
        keywordAdvice: ['补充资讯导向关键词'],
        sourceAdvice: ['改用 36kr'],
      })
    )
    expect(agentLog.resultValidationAttempts[0]).toEqual(
      expect.objectContaining({
        decision: 'accept',
        satisfactionScore: 0.92,
      })
    )
    expect(await exists(join(taskDir, 'commands'))).toBe(false)
    expect(await exists(join(taskDir, 'items'))).toBe(false)
    expect(detailLogs).toEqual([])
    expect(
      agentDispatchLogs.some((entry) =>
        entry.includes('agent planner#1 started task=task_demo_workflow request=req_workflow')
      )
    ).toBe(true)
    expect(
      agentDispatchLogs.some((entry) =>
        entry.includes('agent planner#2 completed') &&
        entry.includes('focus="AI Agent"') &&
        entry.includes('keywords=1') &&
        entry.includes('sources=1')
      )
    ).toBe(true)
    expect(
      agentDispatchLogs.some((entry) =>
        entry.includes('agent evaluator#1 completed') &&
        entry.includes('decision=reject') &&
        entry.includes('score=0.42') &&
        entry.includes('retry="需要技术资讯源"')
      )
    ).toBe(true)
    expect(
      agentDispatchLogs.some((entry) =>
        entry.includes('agent evaluator#1 problems: source 不匹配')
      )
    ).toBe(true)
    expect(
      agentDispatchLogs.some((entry) =>
        entry.includes('agent evaluator#1 keywordAdvice: 补充资讯导向关键词')
      )
    ).toBe(true)
    expect(
      agentDispatchLogs.some((entry) =>
        entry.includes('agent evaluator#1 sourceAdvice: 改用 36kr')
      )
    ).toBe(true)
    expect(
      agentDispatchLogs.some((entry) =>
        entry.includes('agent resultValidator#1 completed') &&
        entry.includes('decision=accept') &&
        entry.includes('satisfaction=0.92')
      )
    ).toBe(true)
    expect(
      agentDispatchLogs.every((entry) =>
        /^agent (planner|evaluator|resultValidator)#/.test(entry)
      )
    ).toBe(true)
  })
})

test('workflow skips wiki compilation by default and completes with raw artifacts', async () => {
  await withTempDir(async (dataDir) => {
    let wikiCompilerCalled = false
    const taskStore = createTaskStore({
      dataDir,
      publicBaseUrl: 'https://smart-search.local',
      generateTaskId: () => 'task_skip_wiki_by_default',
    })
    const taskRecord = await taskStore.createTask({
      query: 'AI Agent 行业资讯',
      requestId: 'req_skip_wiki_by_default',
    })
    const workflowRunner = createWorkflowRunnerImpl({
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
      resultValidator: createAcceptingResultValidator(),
      commandExecutor: {
        async execute(command) {
          if (command.phase === 'discovery') {
            return {
              stdout: JSON.stringify([
                {
                  rank: 1,
                  title: 'AI Agent 行业进入落地期',
                  date: '2026-04-23',
                  url: 'https://36kr.com/p/skip-wiki',
                },
              ]),
              stderr: '',
              exitCode: 0,
            }
          }

          return {
            stdout: JSON.stringify([
              { field: 'title', value: 'AI Agent 行业进入落地期' },
              { field: 'url', value: 'https://36kr.com/p/skip-wiki' },
              { field: 'body', value: 'AI Agent 行业资讯 文章 这是文章正文内容 '.repeat(5) },
            ]),
            stderr: '',
            exitCode: 0,
          }
        },
      },
      wikiCompiler: {
        async compile() {
          wikiCompilerCalled = true
          throw new Error('wiki compiler should be skipped')
        },
      },
    })

    await workflowRunner.runTask(taskRecord.taskId)

    const nextTaskRecord = await taskStore.getTask(taskRecord.taskId)
    const detail = await taskStore.getTaskDetail(taskRecord.taskId)
    const taskDir = join(dataDir, 'tasks', taskRecord.taskId)

    expect(wikiCompilerCalled).toBe(false)
    expect(nextTaskRecord.status).toBe('completed')
    expect(nextTaskRecord.reportStatus).toBe('skipped')
    expect(nextTaskRecord.nodeHistory.map((entry) => entry.node)).toContain('finalizeTask')
    expect(nextTaskRecord.nodeHistory.map((entry) => entry.node)).not.toContain('compileWiki')
    expect(detail.reportStatus).toBe('skipped')
    expect(detail).not.toHaveProperty('wiki')
    expect(await exists(join(taskDir, '36kr', 'AI Agent 行业进入落地期.md'))).toBe(true)
    expect(await exists(join(taskDir, 'wiki', 'manifest.json'))).toBe(false)
  })
})

test('workflow continues with warnings when final plan evaluation is usable after retries', async () => {
  await withTempDir(async (dataDir) => {
    const plannerCalls = []
    const evaluatorCalls = []
    const taskStore = createTaskStore({
      dataDir,
      generateTaskId: () => 'task_usable_plan_after_retries',
    })
    const taskRecord = await taskStore.createTask({
      query: '最近 AI Agent 方向有哪些热门产品、文章和讨论？',
      requestId: 'req_usable_plan_after_retries',
    })
    const workflowRunner = createWorkflowRunner({
      taskStore,
      sourceCatalog: createSourceCatalog(),
      planner: {
        async plan({ feedback, attempt }) {
          plannerCalls.push({ feedback, attempt })

          return {
            focusTopic: 'AI Agent',
            keywords: [
              'AI agent products latest',
              'AI agent articles recent',
              'AI agent discussions trending',
            ],
            sourcePlans: [
              {
                sourceKey: '36kr.search',
                keywords: ['AI Agent 产品', 'AI Agent 文章'],
                discoveryLimit: 1,
              },
            ],
          }
        },
      },
      evaluator: {
        async evaluate({ attempt }) {
          evaluatorCalls.push({ attempt })

          return {
            isMatch: false,
            score: attempt === 3 ? 0.79 : 0.48,
            problems: ['关键词仍可继续细化'],
            keywordAdvice: ['补充热门子主题词'],
            sourceAdvice: ['可补充更多垂直文章源'],
            retryReason: '计划有小问题但大体可执行',
          }
        },
      },
      resultValidator: createAcceptingResultValidator(),
      commandExecutor: {
        async execute(command) {
          if (command.phase === 'discovery') {
            return {
              stdout: JSON.stringify([
                {
                  rank: 1,
                  title: 'AI Agent 热门产品和讨论',
                  date: '2026-04-23',
                  url: 'https://36kr.com/p/agent-trends',
                },
              ]),
              stderr: '',
              exitCode: 0,
            }
          }

          return {
            stdout: JSON.stringify([
              { field: 'title', value: 'AI Agent 热门产品和讨论' },
              { field: 'author', value: '时氪分享' },
              { field: 'date', value: '2026-04-23 11:13' },
              { field: 'url', value: 'https://36kr.com/p/agent-trends' },
              { field: 'body', value: 'AI Agent 热门产品 文章 讨论 正文内容 '.repeat(5) },
            ]),
            stderr: '',
            exitCode: 0,
          }
        },
      },
      wikiCompiler: {
        async compile() {
          return {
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

    expect(plannerCalls).toHaveLength(3)
    expect(evaluatorCalls).toHaveLength(3)
    expect(nextTaskRecord.status).toBe('completed_with_errors')
    expect(nextTaskRecord.retryCount).toBe(3)
    expect(nextTaskRecord.discoveryCommands.length).toBeGreaterThan(0)
    expect(nextTaskRecord.progress.itemCount).toBe(1)
    expect(nextTaskRecord.evaluationAttempts).toHaveLength(3)
    expect(nextTaskRecord.errors).toEqual([
      expect.objectContaining({
        code: 'PLAN_EVALUATION_DEGRADED',
        message: expect.stringContaining('计划有小问题但大体可执行'),
      }),
    ])
    expect(nextTaskRecord.nodeHistory.map((entry) => entry.node)).toEqual(
      expect.arrayContaining(['buildDiscoveryCommands', 'runDiscovery', 'runDetail'])
    )
  })
})

test('workflow proceeds after first high-confidence revise plan evaluation', async () => {
  await withTempDir(async (dataDir) => {
    const plannerCalls = []
    const evaluatorCalls = []
    const taskStore = createTaskStore({
      dataDir,
      generateTaskId: () => 'task_proceed_after_high_confidence_revise',
    })
    const taskRecord = await taskStore.createTask({
      query: '调研最近 AI Agent 搜索产品的市场动态',
      requestId: 'req_proceed_after_high_confidence_revise',
    })
    const workflowRunner = createWorkflowRunner({
      taskStore,
      sourceCatalog: createSourceCatalog(),
      planner: {
        async plan({ feedback, attempt }) {
          plannerCalls.push({ feedback, attempt })

          return {
            focusTopic: 'AI Agent 搜索产品',
            keywords: ['AI Agent 搜索产品 市场动态', 'AI agent search product launches'],
            sourcePlans: [
              {
                sourceKey: '36kr.search',
                keywords: ['AI Agent 搜索产品 市场动态'],
                discoveryLimit: 1,
              },
            ],
          }
        },
      },
      evaluator: {
        async evaluate({ attempt }) {
          evaluatorCalls.push({ attempt })

          return {
            decision: 'revise',
            isMatch: false,
            score: 0.8,
            problems: ['关键词还可继续细化'],
            blockingProblems: [],
            keywordAdvice: ['补充融资、发布、竞争格局短语'],
            sourceAdvice: [],
            retryTargets: [
              {
                type: 'keyword',
                aspectId: 'articles',
                reason: '关键词可优化但不阻断执行',
                advice: ['AI agent search startup funding'],
              },
            ],
            retryReason: '计划整体可执行，关键词可后续优化',
          }
        },
      },
      resultValidator: createAcceptingResultValidator(),
      commandExecutor: {
        async execute(command) {
          if (command.phase === 'discovery') {
            return {
              stdout: JSON.stringify([
                {
                  rank: 1,
                  title: 'AI Agent 搜索产品市场动态',
                  date: '2026-05-01',
                  url: 'https://36kr.com/p/high-confidence-revise',
                },
              ]),
              stderr: '',
              exitCode: 0,
            }
          }

          return {
            stdout: JSON.stringify([
              { field: 'title', value: 'AI Agent 搜索产品市场动态' },
              { field: 'author', value: '时氪分享' },
              { field: 'date', value: '2026-05-01 10:00' },
              { field: 'url', value: 'https://36kr.com/p/high-confidence-revise' },
              { field: 'body', value: 'AI Agent 搜索产品 市场动态 发布 融资 竞争格局 正文内容 '.repeat(5) },
            ]),
            stderr: '',
            exitCode: 0,
          }
        },
      },
      wikiCompiler: {
        async compile() {
          return {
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

    expect(plannerCalls).toHaveLength(1)
    expect(evaluatorCalls).toHaveLength(1)
    expect(nextTaskRecord.status).toBe('completed_with_errors')
    expect(nextTaskRecord.discoveryCommands.length).toBeGreaterThan(0)
    expect(nextTaskRecord.progress.itemCount).toBe(1)
    expect(nextTaskRecord.evaluationAttempts).toHaveLength(1)
    expect(nextTaskRecord.errors).toEqual([
      expect.objectContaining({
        code: 'PLAN_EVALUATION_DEGRADED',
        message: expect.stringContaining('计划整体可执行'),
      }),
    ])
  })
})

test('workflow passes previous plan back to planner for local retry targets', async () => {
  await withTempDir(async (dataDir) => {
    const plannerCalls = []
    const taskStore = createTaskStore({
      dataDir,
      generateTaskId: () => 'task_local_retry_previous_plan',
    })
    const taskRecord = await taskStore.createTask({
      query: '最近 AI Agent 方向有哪些热门文章？',
      requestId: 'req_local_retry_previous_plan',
    })
    const firstPlan = {
      focusTopic: 'AI Agent',
      keywords: ['AI agent articles'],
      sourcePlans: [
        {
          aspectId: 'articles',
          sourceKey: 'google-news.search',
          keywords: ['AI agent articles'],
          discoveryLimit: 1,
        },
      ],
    }
    const secondPlan = {
      ...firstPlan,
      sourcePlans: [
        ...firstPlan.sourcePlans,
        {
          aspectId: 'articles',
          sourceKey: '36kr.search',
          keywords: ['AI Agent 热门文章'],
          discoveryLimit: 1,
        },
      ],
    }
    const workflowRunner = createWorkflowRunner({
      taskStore,
      sourceCatalog: createSourceCatalog(),
      planner: {
        async plan(args) {
          plannerCalls.push(args)
          return args.attempt === 1 ? firstPlan : secondPlan
        },
      },
      evaluator: {
        async evaluate({ attempt }) {
          if (attempt === 1) {
            return {
              decision: 'revise',
              isMatch: false,
              score: 0.42,
              problems: ['文章源需要补强'],
              keywordAdvice: [],
              sourceAdvice: ['补充 36kr.search'],
              retryTargets: [
                {
                  type: 'source',
                  aspectId: 'articles',
                  reason: '文章源需要补强',
                  advice: ['36kr.search'],
                },
              ],
              retryReason: '文章源需要补强',
            }
          }

          return {
            decision: 'accept',
            isMatch: true,
            score: 0.91,
            problems: [],
            keywordAdvice: [],
            sourceAdvice: [],
            retryTargets: [],
            retryReason: '',
          }
        },
      },
      resultValidator: createAcceptingResultValidator(),
      commandExecutor: {
        async execute(command) {
          if (command.phase === 'discovery') {
            return {
              stdout: JSON.stringify([
                {
                  rank: 1,
                  title: 'AI Agent 热门文章',
                  date: '2026-04-23',
                  url: 'https://36kr.com/p/local-retry',
                },
              ]),
              stderr: '',
              exitCode: 0,
            }
          }

          return {
            stdout: JSON.stringify([
              { field: 'title', value: 'AI Agent 热门文章' },
              { field: 'url', value: 'https://36kr.com/p/local-retry' },
              { field: 'body', value: 'AI Agent 热门文章 正文内容 '.repeat(5) },
            ]),
            stderr: '',
            exitCode: 0,
          }
        },
      },
      wikiCompiler: {
        async compile() {
          return {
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

    expect(plannerCalls).toHaveLength(2)
    expect(plannerCalls[1]).toEqual(
      expect.objectContaining({
        previousPlan: firstPlan,
        feedback: expect.objectContaining({
          retryTargets: [
            {
              type: 'source',
              aspectId: 'articles',
              reason: '文章源需要补强',
              advice: ['36kr.search'],
            },
          ],
        }),
      })
    )
  })
})

test('workflow force proceeds with executable plan when planning retry budget is exhausted', async () => {
  await withTempDir(async (dataDir) => {
    const taskStore = createTaskStore({
      dataDir,
      generateTaskId: () => 'task_force_proceed_after_budget',
    })
    const taskRecord = await taskStore.createTask({
      query: '最近 AI Agent 方向有哪些热门文章？',
      requestId: 'req_force_proceed_after_budget',
    })
    const workflowRunner = createWorkflowRunner({
      taskStore,
      sourceCatalog: createSourceCatalog(),
      planner: {
        async plan() {
          return {
            focusTopic: 'AI Agent',
            keywords: ['AI Agent 热门文章'],
            sourcePlans: [
              {
                sourceKey: '36kr.search',
                keywords: ['AI Agent 热门文章'],
                discoveryLimit: 1,
              },
            ],
          }
        },
      },
      evaluator: {
        async evaluate() {
          return {
            decision: 'reject',
            isMatch: false,
            score: 0.2,
            problems: ['计划仍不理想'],
            keywordAdvice: ['关键词需要补强'],
            sourceAdvice: ['source 需要补强'],
            retryTargets: [
              {
                type: 'keyword',
                aspectId: 'articles',
                reason: '关键词需要补强',
                advice: ['AI agent article trends'],
              },
            ],
            retryReason: '计划仍不理想',
          }
        },
      },
      resultValidator: createAcceptingResultValidator(),
      commandExecutor: {
        async execute(command) {
          if (command.phase === 'discovery') {
            return {
              stdout: JSON.stringify([
                {
                  rank: 1,
                  title: 'AI Agent 热门文章',
                  date: '2026-04-23',
                  url: 'https://36kr.com/p/force-proceed',
                },
              ]),
              stderr: '',
              exitCode: 0,
            }
          }

          return {
            stdout: JSON.stringify([
              { field: 'title', value: 'AI Agent 热门文章' },
              { field: 'url', value: 'https://36kr.com/p/force-proceed' },
              { field: 'body', value: 'AI Agent 热门文章 正文内容 '.repeat(5) },
            ]),
            stderr: '',
            exitCode: 0,
          }
        },
      },
      wikiCompiler: {
        async compile() {
          return {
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
    expect(nextTaskRecord.retryCount).toBe(3)
    expect(nextTaskRecord.discoveryCommands.length).toBeGreaterThan(0)
    expect(nextTaskRecord.evaluationAttempts.at(-1)).toEqual(
      expect.objectContaining({
        forcedProceed: true,
        forcedProceedReason: 'planning_retry_budget_exhausted',
      })
    )
  })
})

test('workflow emits only agent dispatch logs when debug logs are enabled', async () => {
  await withTempDir(async (dataDir) => {
    const capturedLogs = []
    const originalConsoleLog = console.log
    const taskStore = createTaskStore({
      dataDir,
      generateTaskId: () => 'task_debug_workflow_logs',
    })
    const taskRecord = await taskStore.createTask({
      query: 'AI Agent 行业资讯',
      requestId: 'req_debug_workflow_logs',
    })
    const workflowRunner = createWorkflowRunner({
      taskStore,
      sourceCatalog: createSourceCatalog(),
      debugLogs: true,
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
      resultValidator: createAcceptingResultValidator(),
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
              { field: 'url', value: 'https://36kr.com/p/1234567890' },
              { field: 'body', value: 'AI Agent 行业资讯 文章 这是文章正文内容 '.repeat(5) },
            ]),
            stderr: '',
            exitCode: 0,
          }
        },
      },
      wikiCompiler: {
        async compile() {
          return {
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

    console.log = (...args) => {
      capturedLogs.push(args.join(' '))
    }

    try {
      await workflowRunner.runTask(taskRecord.taskId)
    } finally {
      console.log = originalConsoleLog
    }

    expect(capturedLogs.some((entry) => entry.includes('agent planner#1 started'))).toBe(true)
    expect(capturedLogs.some((entry) => entry.includes('agent evaluator#1 completed'))).toBe(true)
    expect(capturedLogs.some((entry) => entry.includes('agent resultValidator#1 completed'))).toBe(true)
    expect(
      capturedLogs.some(
        (entry) =>
          entry.includes('workflow_started') ||
          entry.includes('workflow_command_completed') ||
          entry.includes('workflow_node_completed') ||
          entry.includes('evaluator_model_') ||
          entry.includes('wiki_compile_') ||
          entry.trim().startsWith('{')
      )
    ).toBe(false)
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
      resultValidator: createAcceptingResultValidator(),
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
              { field: 'body', value: 'AI Agent 行业资讯 文章 这是文章正文内容 '.repeat(5) },
            ]),
            stderr: '',
            exitCode: 0,
          }
        },
      },
      wikiCompiler: {
        async compile() {
          return {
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
      resultValidator: createAcceptingResultValidator(),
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
              { field: 'body', value: 'AI Agent 行业资讯 文章 这是文章正文内容 '.repeat(5) },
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
    expect(detail.status).toBe('completed')
    expect(detail.errorCount).toBe(nextTaskRecord.errors.length)
    expect(detail).not.toHaveProperty('wiki')
    expect(detail).not.toHaveProperty('wikiCompileError')
    expect(detail.platforms).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          platform: '36kr',
          files: expect.arrayContaining([
            expect.objectContaining({
              name: 'AI Agent 行业进入落地期.md',
              fileType: 'markdown',
              phase: null,
            }),
          ]),
        }),
      ])
    )
    expect(await exists(join(taskDir, '36kr', 'AI Agent 行业进入落地期.md'))).toBe(true)
    expect(await exists(join(taskDir, 'wiki', 'manifest.json'))).toBe(false)
  })
})

test('workflow passes only the selected wiki subset into wiki compilation', async () => {
  await withTempDir(async (dataDir) => {
    const taskStore = createTaskStore({
      dataDir,
      generateTaskId: () => 'task_demo_wiki_subset',
    })
    const taskRecord = await taskStore.createTask({
      query: 'AI Agent 行业资讯',
      requestId: 'req_wiki_subset',
    })
    const wikiCompilerCalls = []
    const sourceCatalog = {
      buildDiscoveryCommands() {
        return [
          { commandId: 'cmd_discovery_1', phase: 'discovery', sourceKey: '36kr.search', status: 'queued' },
        ]
      },
      parseDiscoveryOutput() {
        return [
          { candidateId: 'cand_36kr_1', source: '36kr', sourceKey: '36kr.search', title: '36kr 1' },
          { candidateId: 'cand_36kr_2', source: '36kr', sourceKey: '36kr.search', title: '36kr 2' },
          { candidateId: 'cand_weibo_1', source: 'weibo', sourceKey: 'weibo.search', title: 'weibo 1' },
          { candidateId: 'cand_youtube_1', source: 'youtube', sourceKey: 'youtube.search', title: 'youtube 1' },
        ]
      },
      buildDetailCommands(candidates) {
        return candidates.map((candidate) => ({
          commandId: `cmd_detail_${candidate.candidateId}`,
          phase: 'detail',
          sourceKey: `${candidate.source}.detail`,
          candidateId: candidate.candidateId,
          status: 'queued',
        }))
      },
      normalizeItems({ createItemId }) {
        return [
          {
            itemId: createItemId(),
            source: '36kr',
            sourceKey: '36kr.search',
            title: '36kr rank 1',
            url: 'https://36kr.com/p/1',
            publishedAt: '2026-04-24T08:00:00.000Z',
            articleContent: 'AI Agent 文章 36kr 行业资讯 '.repeat(40),
            transcript: null,
            snippet: null,
            detailStatus: 'succeeded',
            metadata: { rank: 1 },
          },
          {
            itemId: createItemId(),
            source: '36kr',
            sourceKey: '36kr.search',
            title: '36kr rank 2',
            url: 'https://36kr.com/p/2',
            publishedAt: '2026-04-24T07:00:00.000Z',
            articleContent: 'AI Agent 文章 36kr 深度报道 '.repeat(30),
            transcript: null,
            snippet: null,
            detailStatus: 'succeeded',
            metadata: { rank: 2 },
          },
          {
            itemId: createItemId(),
            source: 'weibo',
            sourceKey: 'weibo.search',
            title: 'weibo rank 1',
            url: 'https://weibo.com/1',
            publishedAt: '2026-04-24T09:00:00.000Z',
            articleContent: 'AI Agent 讨论 微博观点 '.repeat(20),
            transcript: null,
            snippet: null,
            detailStatus: 'succeeded',
            metadata: { rank: 1 },
          },
          {
            itemId: createItemId(),
            source: 'youtube',
            sourceKey: 'youtube.search',
            title: 'youtube rank 1',
            url: 'https://youtube.com/watch?v=1',
            publishedAt: '2026-04-24T06:00:00.000Z',
            articleContent: null,
            transcript: 'AI Agent 视频 字幕内容 '.repeat(50),
            snippet: null,
            detailStatus: 'succeeded',
            metadata: { rank: 1 },
          },
        ]
      },
    }
    const workflowRunner = createWorkflowRunner({
      taskStore,
      sourceCatalog,
      wikiCompileMaxItems: 3,
      planner: {
        async plan() {
          return {
            focusTopic: 'AI Agent',
            keywords: ['AI Agent 文章'],
            sourcePlans: [
              { sourceKey: '36kr.search', keywords: ['AI Agent 文章'], discoveryLimit: 2 },
              { sourceKey: 'weibo.search', keywords: ['AI Agent 讨论'], discoveryLimit: 1 },
              { sourceKey: 'youtube.search', keywords: ['AI Agent 视频'], discoveryLimit: 1 },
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
      resultValidator: createAcceptingResultValidator(),
      commandExecutor: {
        async execute() {
          return {
            stdout: '[]',
            stderr: '',
            exitCode: 0,
          }
        },
      },
      wikiCompiler: {
        async compile({ items }) {
          wikiCompilerCalls.push(items)
          return {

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

    expect(wikiCompilerCalls).toHaveLength(1)
    expect(wikiCompilerCalls[0]).toHaveLength(3)
    expect(wikiCompilerCalls[0].map((item) => item.source)).toEqual(['36kr', 'weibo', 'youtube'])
  })
})

test('workflow skips persistence for items without article content or transcript', async () => {
  await withTempDir(async (dataDir) => {
    const taskStore = createTaskStore({
      dataDir,
      publicBaseUrl: 'https://smart-search.local',
      generateTaskId: () => 'task_demo_filter_empty_items',
    })
    const taskRecord = await taskStore.createTask({
      query: 'AI Agent 行业资讯',
      requestId: 'req_filter_empty_items',
    })
    const workflowRunner = createWorkflowRunner({
      taskStore,
      sourceCatalog: {
        buildDiscoveryCommands() {
          return [
            {
              source: 'weibo',
              sourceKey: 'weibo.search',
              argv: ['opencli', 'weibo', 'search', 'AI Agent', '-f', 'json'],
              keyword: 'AI Agent',
              timeoutMs: 45000,
            },
          ]
        },
        parseDiscoveryOutput(commandRun) {
          return [
            {
              candidateId: 'cand_retained',
              source: 'weibo',
              sourceKey: commandRun.sourceKey,
              contentType: 'post',
              title: '有正文的微博',
              url: 'https://weibo.com/retained',
              snippet: '作者A',
              rank: 1,
              publishedAt: '2026-04-24 09:00',
              dedupeKey: 'https://weibo.com/retained',
              discoveryCommandId: commandRun.commandId,
              raw: { url: 'https://weibo.com/retained' },
            },
            {
              candidateId: 'cand_filtered',
              source: 'weibo',
              sourceKey: commandRun.sourceKey,
              contentType: 'post',
              title: '只有摘要的微博',
              url: 'https://weibo.com/filtered',
              snippet: '作者B',
              rank: 2,
              publishedAt: '2026-04-24 08:00',
              dedupeKey: 'https://weibo.com/filtered',
              discoveryCommandId: commandRun.commandId,
              raw: { url: 'https://weibo.com/filtered' },
            },
          ]
        },
        buildDetailCommands(candidates) {
          return candidates.map((candidate) => ({
            source: 'weibo',
            sourceKey: 'weibo.post',
            argv: ['opencli', 'weibo', 'post', candidate.url, '-f', 'json'],
            candidateId: candidate.candidateId,
            targetRef: candidate.url,
            contentType: 'post',
            timeoutMs: 45000,
          }))
        },
        normalizeItems({ taskId, candidates, detailRuns, createItemId }) {
          return candidates.map((candidate) => {
            const detailRun = detailRuns.find((entry) => entry.candidateId === candidate.candidateId)

            if (candidate.candidateId === 'cand_retained') {
              return {
                itemId: createItemId(),
                taskId,
                source: 'weibo',
                sourceKey: candidate.sourceKey,
                contentType: 'post',
                title: '有正文的微博',
                url: candidate.url,
                author: '作者A',
                publishedAt: candidate.publishedAt,
                snippet: '保留摘要',
                articleContent: 'AI Agent 行业资讯 这是正文内容 '.repeat(5),
                transcript: null,
                metadata: { rank: 1 },
                discoveryCommandId: candidate.discoveryCommandId,
                detailCommandIds: detailRun ? [detailRun.commandId] : [],
                detailStatus: 'succeeded',
                rawRefs: { candidate: candidate.raw },
              }
            }

            return {
              itemId: createItemId(),
              taskId,
              source: 'weibo',
              sourceKey: candidate.sourceKey,
              contentType: 'post',
              title: '只有摘要的微博',
              url: candidate.url,
              author: '作者B',
              publishedAt: candidate.publishedAt,
              snippet: '只有摘要，不该落盘',
              articleContent: null,
              transcript: null,
              metadata: { rank: 2 },
              discoveryCommandId: candidate.discoveryCommandId,
              detailCommandIds: detailRun ? [detailRun.commandId] : [],
              detailStatus: 'succeeded',
              rawRefs: { candidate: candidate.raw },
            }
          })
        },
      },
      planner: {
        async plan() {
          return {
            focusTopic: 'AI Agent',
            keywords: ['AI Agent 行业资讯'],
            sourcePlans: [
              {
                sourceKey: 'weibo.search',
                keywords: ['AI Agent 行业资讯'],
                discoveryLimit: 2,
              },
            ],
          }
        },
      },
      evaluator: {
        async evaluate() {
          return {
            isMatch: true,
            score: 0.9,
            problems: [],
            keywordAdvice: [],
            sourceAdvice: [],
            retryReason: '',
          }
        },
      },
      resultValidator: createAcceptingResultValidator(),
      commandExecutor: {
        async execute(command) {
          if (command.phase === 'discovery') {
            return {
              stdout: JSON.stringify([]),
              stderr: '',
              exitCode: 0,
            }
          }

          return {
            stdout: JSON.stringify([]),
            stderr: '',
            exitCode: 0,
          }
        },
      },
      wikiCompiler: {
        async compile({ items }) {
          return {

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
    const detail = await taskStore.getTaskDetail(taskRecord.taskId)
    const taskDir = join(dataDir, 'tasks', taskRecord.taskId)
    const platformEntries = (await readdir(join(taskDir, 'weibo'))).sort()
    const markdown = await readFile(join(taskDir, 'weibo', '有正文的微博.md'), 'utf8')
    const detailRuns = JSON.parse(await readFile(join(taskDir, 'weibo', 'detail.json'), 'utf8'))
    const discoveryRuns = JSON.parse(await readFile(join(taskDir, 'weibo', 'discovery.json'), 'utf8'))

    expect(nextTaskRecord.status).toBe('completed')
    expect(nextTaskRecord.progress.itemCount).toBe(1)
    expect(nextTaskRecord.itemIndex).toEqual([
      expect.objectContaining({
        title: '有正文的微博',
        url: 'https://weibo.com/retained',
      }),
    ])
    expect(platformEntries).toEqual(['detail.json', 'discovery.json', '有正文的微博.md'])
    expect(markdown).toContain('这是正文内容')
    expect(markdown).not.toContain('只有摘要，不该落盘')
    expect(detailRuns).toHaveLength(1)
    expect(detailRuns[0].candidateId).toBe('cand_retained')
    expect(discoveryRuns).toHaveLength(1)
    expect(detail.platforms).toEqual([
      {
        platform: 'weibo',
        files: [
          {
            name: '有正文的微博.md',
            fileType: 'markdown',
            phase: null,
            url: 'https://smart-search.local/data/tasks/task_demo_filter_empty_items/weibo/%E6%9C%89%E6%AD%A3%E6%96%87%E7%9A%84%E5%BE%AE%E5%8D%9A.md',
          },
        ],
      },
    ])
  })
})

test('workflow quality-gates detail items and persists accepted plus rejected decisions', async () => {
  await withTempDir(async (dataDir) => {
    const validatorCalls = []
    const taskStore = createTaskStore({
      dataDir,
      generateTaskId: () => 'task_incremental_gate',
    })
    const taskRecord = await taskStore.createTask({
      query: 'AI Agent 行业资讯',
      requestId: 'req_incremental_gate',
    })
    const workflowRunner = createWorkflowRunner({
      taskStore,
      sourceCatalog: {
        buildDiscoveryCommands() {
          return [
            {
              source: 'test',
              sourceKey: 'test.search',
              argv: ['opencli', 'test', 'search'],
              keyword: 'AI Agent',
              timeoutMs: 45000,
            },
          ]
        },
        parseDiscoveryOutput(commandRun) {
          return [
            {
              candidateId: 'cand_accept',
              source: 'test',
              sourceKey: commandRun.sourceKey,
              contentType: 'article',
              title: 'AI Agent 行业资讯',
              url: 'https://example.com/accept',
              discoveryCommandId: commandRun.commandId,
              raw: {},
            },
            {
              candidateId: 'cand_reject',
              source: 'test',
              sourceKey: commandRun.sourceKey,
              contentType: 'article',
              title: '无正文',
              url: 'https://example.com/reject',
              discoveryCommandId: commandRun.commandId,
              raw: {},
            },
          ]
        },
        buildDetailCommands(candidates) {
          return candidates.map((candidate) => ({
            source: 'test',
            sourceKey: 'test.detail',
            argv: ['opencli', 'test', 'detail', candidate.candidateId],
            candidateId: candidate.candidateId,
            targetRef: candidate.url,
            contentType: 'article',
            timeoutMs: 45000,
          }))
        },
        normalizeItems({ taskId, candidates, detailRuns, createItemId }) {
          return candidates.map((candidate) => {
            const detailRun = detailRuns.find((entry) => entry.candidateId === candidate.candidateId)
            const accepted = candidate.candidateId === 'cand_accept'

            return {
              itemId: createItemId(),
              taskId,
              source: 'test',
              sourceKey: candidate.sourceKey,
              contentType: 'article',
              title: accepted ? 'AI Agent 行业资讯' : '无正文',
              url: candidate.url,
              articleContent: accepted ? 'AI Agent 行业资讯 正文内容 '.repeat(20) : null,
              transcript: null,
              detailStatus: accepted ? 'succeeded' : 'missing',
              discoveryCommandId: candidate.discoveryCommandId,
              detailCommandIds: detailRun ? [detailRun.commandId] : [],
              rawRefs: { candidate: candidate.raw },
            }
          })
        },
      },
      planner: {
        async plan() {
          return {
            focusTopic: 'AI Agent',
            keywords: ['AI Agent 行业资讯'],
            sourcePlans: [
              {
                sourceKey: 'test.search',
                keywords: ['AI Agent 行业资讯'],
                discoveryLimit: 2,
              },
            ],
          }
        },
      },
      evaluator: {
        async evaluate() {
          return {
            isMatch: true,
            score: 0.9,
            problems: [],
            keywordAdvice: [],
            sourceAdvice: [],
            retryReason: '',
          }
        },
      },
      resultValidator: {
        async validate({ items, evidencePackage }) {
          validatorCalls.push({ itemCount: items.length, evidencePackage })
          return {
            isSatisfied: true,
            satisfactionScore: 0.9,
            coverageScore: 0.88,
            missingAspects: [],
            sourceGaps: [],
            retryKeywords: [],
            retrySourceAdvice: [],
            retryReason: '',
            decision: 'accept',
            validatorStage: 'test',
          }
        },
      },
      commandExecutor: {
        async execute(command) {
          if (command.phase === 'discovery') {
            return { stdout: '[]', stderr: '', exitCode: 0 }
          }

          return { stdout: '{}', stderr: '', exitCode: 0 }
        },
      },
      wikiCompiler: {
        async compile() {
          return {
            pages: [
              {
                title: 'Index',
                pageType: 'index',
                summary: 'Index',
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
    const detail = await taskStore.getTaskDetail(taskRecord.taskId)
    const agentLog = JSON.parse(
      await readFile(join(dataDir, 'tasks', taskRecord.taskId, 'run', 'agent-log.json'), 'utf8')
    )

    expect(nextTaskRecord.itemIndex).toHaveLength(1)
    expect(nextTaskRecord.rejectedItemCount).toBe(1)
    expect(agentLog.itemDecisions[0]).toEqual(
      expect.objectContaining({
        title: '无正文',
        reasons: expect.arrayContaining(['PRIMARY_CONTENT_MISSING']),
      })
    )
    expect(agentLog.summary.acceptedItemCount).toBe(1)
    expect(agentLog.summary.rejectedItemCount).toBe(1)
    expect(validatorCalls).toHaveLength(1)
    expect(validatorCalls[0].itemCount).toBe(1)
    expect(validatorCalls[0].evidencePackage.roundStats.acceptedItemCount).toBe(1)
    expect(detail.errorCount).toBe(nextTaskRecord.errors.length)
  })
})

test('workflow reserves candidate slots for late source plans with detail support', async () => {
  await withTempDir(async (dataDir) => {
    const detailCandidateIds = []
    const taskStore = createTaskStore({
      dataDir,
      generateTaskId: () => 'task_fair_detail_candidates',
    })
    const taskRecord = await taskStore.createTask({
      query: 'AI Agent 详情',
      requestId: 'req_fair_detail_candidates',
    })
    const sourceCatalog = {
      buildDiscoveryCommands() {
        return [
          {
            source: 'google',
            sourceKey: 'google.search',
            keyword: 'AI Agent 详情',
            argv: ['opencli', 'google', 'search', 'AI Agent 详情'],
          },
          {
            source: 'zhihu',
            sourceKey: 'zhihu.search',
            keyword: 'AI Agent 详情',
            argv: ['opencli', 'zhihu', 'search', 'AI Agent 详情'],
          },
        ]
      },
      parseDiscoveryOutput(commandRun) {
        if (commandRun.sourceKey === 'google.search') {
          return [1, 2, 3].map((rank) => ({
            candidateId: `cand_google_${rank}`,
            source: 'google',
            sourceKey: 'google.search',
            contentType: 'webpage',
            title: `Google result ${rank}`,
            url: `https://example.com/google-${rank}`,
            rank,
            dedupeKey: `https://example.com/google-${rank}`,
            discoveryCommandId: commandRun.commandId,
            raw: {},
          }))
        }

        return [
          {
            candidateId: 'cand_zhihu_detail',
            source: 'zhihu',
            sourceKey: 'zhihu.search',
            contentType: 'discussion',
            title: '知乎 AI Agent 详情讨论',
            url: 'https://www.zhihu.com/question/1',
            rank: 1,
            dedupeKey: 'https://www.zhihu.com/question/1',
            discoveryCommandId: commandRun.commandId,
            raw: {},
          },
        ]
      },
      buildDetailCommands(candidates) {
        return candidates.map((candidate) => {
          detailCandidateIds.push(candidate.candidateId)

          return {
            source: candidate.source,
            sourceKey: `${candidate.source}.detail`,
            argv: ['opencli', candidate.source, 'detail', candidate.url],
            candidateId: candidate.candidateId,
            targetRef: candidate.url,
            contentType: candidate.contentType,
          }
        })
      },
      normalizeItems({ taskId, candidates, detailRuns, createItemId }) {
        return candidates.map((candidate) => {
          const detailRun = detailRuns.find((entry) => entry.candidateId === candidate.candidateId)

          return {
            itemId: createItemId(),
            taskId,
            source: candidate.source,
            sourceKey: candidate.sourceKey,
            contentType: candidate.contentType,
            title: candidate.title,
            url: candidate.url,
            articleContent: `${candidate.title} AI Agent 详情 正文内容 `.repeat(20),
            transcript: null,
            detailStatus: 'succeeded',
            discoveryCommandId: candidate.discoveryCommandId,
            detailCommandIds: detailRun ? [detailRun.commandId] : [],
            rawRefs: { candidate: candidate.raw },
          }
        })
      },
    }
    const workflowRunner = createWorkflowRunner({
      taskStore,
      sourceCatalog,
      targetItemCount: 3,
      planner: {
        async plan() {
          return {
            focusTopic: 'AI Agent',
            keywords: ['AI Agent 详情'],
            sourcePlans: [
              { sourceKey: 'google.search', keywords: ['AI Agent 详情'], discoveryLimit: 3 },
              { sourceKey: 'zhihu.search', keywords: ['AI Agent 详情'], discoveryLimit: 1 },
            ],
          }
        },
      },
      evaluator: {
        async evaluate() {
          return {
            isMatch: true,
            score: 0.9,
            problems: [],
            keywordAdvice: [],
            sourceAdvice: [],
            retryReason: '',
          }
        },
      },
      resultValidator: createAcceptingResultValidator(),
      commandExecutor: {
        async execute() {
          return { stdout: '[]', stderr: '', exitCode: 0 }
        },
      },
      wikiCompiler: {
        async compile() {
          return {
            pages: [
              {
                title: 'Index',
                pageType: 'index',
                summary: 'Index',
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

    expect(detailCandidateIds).toContain('cand_zhihu_detail')
    expect(nextTaskRecord.itemIndex).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          title: '知乎 AI Agent 详情讨论',
          sourceKey: 'zhihu.search',
        }),
      ])
    )
  })
})

test('workflow limits default detail candidates to 80', async () => {
  await withTempDir(async (dataDir) => {
    let detailCandidateCount = 0
    const taskStore = createTaskStore({
      dataDir,
      generateTaskId: () => 'task_default_target_item_count',
    })
    const taskRecord = await taskStore.createTask({
      query: 'AI Agent 详情',
      requestId: 'req_default_target_item_count',
    })
    const sourceCatalog = {
      buildDiscoveryCommands() {
        return [
          {
            source: 'test',
            sourceKey: 'test.search',
            keyword: 'AI Agent 详情',
            argv: ['opencli', 'test', 'search'],
          },
        ]
      },
      parseDiscoveryOutput(commandRun) {
        return Array.from({ length: 81 }, (_, index) => {
          const rank = index + 1

          return {
            candidateId: `cand_${rank}`,
            source: 'test',
            sourceKey: 'test.search',
            contentType: 'article',
            title: `AI Agent 详情 ${rank}`,
            url: `https://example.com/${rank}`,
            rank,
            dedupeKey: `https://example.com/${rank}`,
            discoveryCommandId: commandRun.commandId,
            raw: {},
          }
        })
      },
      buildDetailCommands(candidates) {
        detailCandidateCount = candidates.length

        return candidates.map((candidate) => ({
          source: candidate.source,
          sourceKey: 'test.detail',
          argv: ['opencli', 'test', 'detail', candidate.url],
          candidateId: candidate.candidateId,
          targetRef: candidate.url,
          contentType: candidate.contentType,
        }))
      },
      normalizeItems({ taskId, candidates, detailRuns, createItemId }) {
        return candidates.map((candidate) => {
          const detailRun = detailRuns.find((entry) => entry.candidateId === candidate.candidateId)

          return {
            itemId: createItemId(),
            taskId,
            source: candidate.source,
            sourceKey: candidate.sourceKey,
            contentType: candidate.contentType,
            title: candidate.title,
            url: candidate.url,
            articleContent: `${candidate.title} 正文内容 AI Agent `.repeat(20),
            transcript: null,
            detailStatus: 'succeeded',
            discoveryCommandId: candidate.discoveryCommandId,
            detailCommandIds: detailRun ? [detailRun.commandId] : [],
            rawRefs: { candidate: candidate.raw },
          }
        })
      },
    }
    const workflowRunner = createWorkflowRunner({
      taskStore,
      sourceCatalog,
      planner: {
        async plan() {
          return {
            focusTopic: 'AI Agent',
            keywords: ['AI Agent 详情'],
            sourcePlans: [
              { sourceKey: 'test.search', keywords: ['AI Agent 详情'], discoveryLimit: 81 },
            ],
          }
        },
      },
      evaluator: {
        async evaluate() {
          return {
            isMatch: true,
            score: 0.9,
            problems: [],
            keywordAdvice: [],
            sourceAdvice: [],
            retryReason: '',
          }
        },
      },
      resultValidator: createAcceptingResultValidator(),
      commandExecutor: {
        async execute() {
          return { stdout: '[]', stderr: '', exitCode: 0 }
        },
      },
      wikiCompiler: {
        async compile() {
          return {
            pages: [
              {
                title: 'Index',
                pageType: 'index',
                summary: 'Index',
                relativePath: 'index.md',
                content: '# Index\n',
              },
            ],
          }
        },
      },
    })

    await workflowRunner.runTask(taskRecord.taskId)

    expect(detailCandidateCount).toBe(80)
  })
})

test('workflow persists low-relevance detail items with quality flags', async () => {
  await withTempDir(async (dataDir) => {
    const taskStore = createTaskStore({
      dataDir,
      generateTaskId: () => 'task_low_relevance_gate',
    })
    const taskRecord = await taskStore.createTask({
      query: 'AI Agent 行业资讯',
      requestId: 'req_low_relevance_gate',
    })
    const workflowRunner = createWorkflowRunner({
      taskStore,
      sourceCatalog: {
        buildDiscoveryCommands() {
          return [
            {
              source: 'test',
              sourceKey: 'test.search',
              argv: ['opencli', 'test', 'search'],
              keyword: 'AI Agent',
              timeoutMs: 45000,
            },
          ]
        },
        parseDiscoveryOutput(commandRun) {
          return [
            {
              candidateId: 'cand_relevant',
              source: 'test',
              sourceKey: commandRun.sourceKey,
              contentType: 'article',
              title: 'AI Agent 行业资讯',
              url: 'https://example.com/relevant',
              discoveryCommandId: commandRun.commandId,
              raw: {},
            },
            {
              candidateId: 'cand_low_relevance',
              source: 'test',
              sourceKey: commandRun.sourceKey,
              contentType: 'article',
              title: '足球赛事复盘',
              url: 'https://example.com/football',
              discoveryCommandId: commandRun.commandId,
              raw: {},
            },
          ]
        },
        buildDetailCommands(candidates) {
          return candidates.map((candidate) => ({
            source: 'test',
            sourceKey: 'test.detail',
            argv: ['opencli', 'test', 'detail', candidate.candidateId],
            candidateId: candidate.candidateId,
            targetRef: candidate.url,
            contentType: 'article',
            timeoutMs: 45000,
          }))
        },
        normalizeItems({ taskId, candidates, detailRuns, createItemId }) {
          return candidates.map((candidate) => {
            const detailRun = detailRuns.find((entry) => entry.candidateId === candidate.candidateId)
            const relevant = candidate.candidateId === 'cand_relevant'

            return {
              itemId: createItemId(),
              taskId,
              source: 'test',
              sourceKey: candidate.sourceKey,
              contentType: 'article',
              title: relevant ? 'AI Agent 行业资讯' : '足球赛事复盘',
              url: candidate.url,
              articleContent: relevant
                ? 'AI Agent 行业资讯 正文内容 企业智能体 产品发布 '.repeat(20)
                : '足球赛事复盘 球队阵容 防守战术 赛后采访 '.repeat(20),
              transcript: null,
              detailStatus: 'succeeded',
              discoveryCommandId: candidate.discoveryCommandId,
              detailCommandIds: detailRun ? [detailRun.commandId] : [],
              rawRefs: { candidate: candidate.raw },
            }
          })
        },
      },
      planner: {
        async plan() {
          return {
            focusTopic: 'AI Agent',
            keywords: ['AI Agent 行业资讯'],
            sourcePlans: [
              {
                sourceKey: 'test.search',
                keywords: ['AI Agent 行业资讯'],
                discoveryLimit: 2,
              },
            ],
          }
        },
      },
      evaluator: {
        async evaluate() {
          return {
            isMatch: true,
            score: 0.9,
            problems: [],
            keywordAdvice: [],
            sourceAdvice: [],
            retryReason: '',
          }
        },
      },
      resultValidator: createAcceptingResultValidator(),
      commandExecutor: {
        async execute(command) {
          if (command.phase === 'discovery') {
            return { stdout: '[]', stderr: '', exitCode: 0 }
          }

          return { stdout: '{}', stderr: '', exitCode: 0 }
        },
      },
      wikiCompiler: {
        async compile() {
          return {
            pages: [
              {
                title: 'Index',
                pageType: 'index',
                summary: 'Index',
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
    const taskDir = join(dataDir, 'tasks', taskRecord.taskId)
    const agentLog = JSON.parse(await readFile(join(taskDir, 'run', 'agent-log.json'), 'utf8'))

    expect(nextTaskRecord.itemIndex).toEqual([
      expect.objectContaining({
        title: 'AI Agent 行业资讯',
        url: 'https://example.com/relevant',
      }),
      expect.objectContaining({
        title: '足球赛事复盘',
        url: 'https://example.com/football',
        qualityFlags: expect.arrayContaining(['LOW_RELEVANCE']),
      }),
    ])
    expect(agentLog.itemDecisions).toEqual([])
    expect(await exists(join(taskDir, 'test', 'AI Agent 行业资讯.md'))).toBe(true)
    expect(await exists(join(taskDir, 'test', '足球赛事复盘.md'))).toBe(true)
  })
})

test('workflow batches accepted item markdown persistence after detail hydration', async () => {
  await withTempDir(async (dataDir) => {
    const taskStore = createTaskStore({
      dataDir,
      generateTaskId: () => 'task_batched_item_persistence',
    })
    const originalWriteItems = taskStore.writeItems
    const writeCalls = []

    taskStore.writeItems = async (taskId, items) => {
      writeCalls.push({ taskId, items })
      return originalWriteItems(taskId, items)
    }

    const taskRecord = await taskStore.createTask({
      query: 'AI Agent 行业资讯',
      requestId: 'req_batched_item_persistence',
    })
    const workflowRunner = createWorkflowRunner({
      taskStore,
      sourceCatalog: {
        buildDiscoveryCommands() {
          return [
            {
              source: 'test',
              sourceKey: 'test.search',
              argv: ['opencli', 'test', 'search'],
              keyword: 'AI Agent',
            },
          ]
        },
        parseDiscoveryOutput(commandRun) {
          return [
            {
              candidateId: 'cand_batch_1',
              source: 'test',
              sourceKey: commandRun.sourceKey,
              contentType: 'article',
              title: 'AI Agent 行业资讯 1',
              url: 'https://example.com/batch-1',
              discoveryCommandId: commandRun.commandId,
              raw: {},
            },
            {
              candidateId: 'cand_batch_2',
              source: 'test',
              sourceKey: commandRun.sourceKey,
              contentType: 'article',
              title: 'AI Agent 行业资讯 2',
              url: 'https://example.com/batch-2',
              discoveryCommandId: commandRun.commandId,
              raw: {},
            },
          ]
        },
        buildDetailCommands(candidates) {
          return candidates.map((candidate) => ({
            source: 'test',
            sourceKey: 'test.detail',
            argv: ['opencli', 'test', 'detail', candidate.candidateId],
            candidateId: candidate.candidateId,
            targetRef: candidate.url,
            contentType: 'article',
          }))
        },
        normalizeItems({ taskId, candidates, detailRuns, createItemId }) {
          return candidates.map((candidate) => ({
            itemId: createItemId(),
            taskId,
            source: 'test',
            sourceKey: candidate.sourceKey,
            contentType: 'article',
            title: candidate.title,
            url: candidate.url,
            articleContent: `${candidate.title} 正文包含 AI Agent 行业资讯和产品发布。`,
            transcript: null,
            detailStatus: 'succeeded',
            discoveryCommandId: candidate.discoveryCommandId,
            detailCommandIds: detailRuns.map((detailRun) => detailRun.commandId),
            rawRefs: { candidate: candidate.raw },
          }))
        },
      },
      planner: {
        async plan() {
          return {
            focusTopic: 'AI Agent',
            keywords: ['AI Agent 行业资讯'],
            sourcePlans: [
              {
                sourceKey: 'test.search',
                keywords: ['AI Agent 行业资讯'],
                discoveryLimit: 2,
              },
            ],
          }
        },
      },
      evaluator: {
        async evaluate() {
          return {
            isMatch: true,
            score: 0.9,
            problems: [],
            keywordAdvice: [],
            sourceAdvice: [],
            retryReason: '',
          }
        },
      },
      resultValidator: createAcceptingResultValidator(),
      commandExecutor: {
        async execute(command) {
          if (command.phase === 'discovery') {
            return { stdout: '[]', stderr: '', exitCode: 0 }
          }

          return { stdout: '{}', stderr: '', exitCode: 0 }
        },
      },
      wikiCompiler: {
        async compile() {
          return {
            pages: [
              {
                title: 'Index',
                pageType: 'index',
                summary: 'Index',
                relativePath: 'index.md',
                content: '# Index\n',
              },
            ],
          }
        },
      },
    })

    await workflowRunner.runTask(taskRecord.taskId)

    expect(writeCalls).toHaveLength(1)
    expect(writeCalls[0].taskId).toBe(taskRecord.taskId)
    expect(writeCalls[0].items.map((item) => item.title)).toEqual([
      'AI Agent 行业资讯 1',
      'AI Agent 行业资讯 2',
    ])
  })
})

test('workflow preserves duplicate same-title accepted markdown from concurrent detail completions', async () => {
  await withTempDir(async (dataDir) => {
    const taskStore = createTaskStore({
      dataDir,
      generateTaskId: () => 'task_duplicate_title_gate',
    })
    const originalWriteItems = taskStore.writeItems
    let sameTitleWriteCount = 0
    let releaseSameTitleWrites
    const sameTitleWriteBarrier = new Promise((resolve) => {
      releaseSameTitleWrites = resolve
    })

    taskStore.writeItems = async (taskId, items) => {
      if (items.length === 1 && items[0].title === 'Same Title') {
        sameTitleWriteCount += 1

        if (sameTitleWriteCount === 2) {
          releaseSameTitleWrites()
        }

        await Promise.race([
          sameTitleWriteBarrier,
          new Promise((resolve) => setTimeout(resolve, 30)),
        ])
      }

      return originalWriteItems(taskId, items)
    }

    const taskRecord = await taskStore.createTask({
      query: 'AI Agent 行业资讯',
      requestId: 'req_duplicate_title_gate',
    })
    const workflowRunner = createWorkflowRunner({
      taskStore,
      detailConcurrency: 2,
      sourceCatalog: {
        buildDiscoveryCommands() {
          return [
            {
              source: 'test',
              sourceKey: 'test.search',
              argv: ['opencli', 'test', 'search'],
              keyword: 'AI Agent',
              timeoutMs: 45000,
            },
          ]
        },
        parseDiscoveryOutput(commandRun) {
          return [
            {
              candidateId: 'cand_same_1',
              source: 'test',
              sourceKey: commandRun.sourceKey,
              contentType: 'article',
              title: 'Same Title',
              url: 'https://example.com/same-1',
              discoveryCommandId: commandRun.commandId,
              raw: {},
            },
            {
              candidateId: 'cand_same_2',
              source: 'test',
              sourceKey: commandRun.sourceKey,
              contentType: 'article',
              title: 'Same Title',
              url: 'https://example.com/same-2',
              discoveryCommandId: commandRun.commandId,
              raw: {},
            },
          ]
        },
        buildDetailCommands(candidates) {
          return candidates.map((candidate) => ({
            source: 'test',
            sourceKey: 'test.detail',
            argv: ['opencli', 'test', 'detail', candidate.candidateId],
            candidateId: candidate.candidateId,
            targetRef: candidate.url,
            contentType: 'article',
            timeoutMs: 45000,
          }))
        },
        normalizeItems({ taskId, candidates, detailRuns, createItemId }) {
          return candidates.map((candidate) => {
            const detailRun = detailRuns.find((entry) => entry.candidateId === candidate.candidateId)

            return {
              itemId: createItemId(),
              taskId,
              source: 'test',
              sourceKey: candidate.sourceKey,
              contentType: 'article',
              title: 'Same Title',
              url: candidate.url,
              articleContent: 'AI Agent 行业资讯 Same Title 正文内容 '.repeat(20),
              transcript: null,
              detailStatus: 'succeeded',
              discoveryCommandId: candidate.discoveryCommandId,
              detailCommandIds: detailRun ? [detailRun.commandId] : [],
              rawRefs: { candidate: candidate.raw },
            }
          })
        },
      },
      planner: {
        async plan() {
          return {
            focusTopic: 'AI Agent',
            keywords: ['AI Agent 行业资讯'],
            sourcePlans: [
              {
                sourceKey: 'test.search',
                keywords: ['AI Agent 行业资讯'],
                discoveryLimit: 2,
              },
            ],
          }
        },
      },
      evaluator: {
        async evaluate() {
          return {
            isMatch: true,
            score: 0.9,
            problems: [],
            keywordAdvice: [],
            sourceAdvice: [],
            retryReason: '',
          }
        },
      },
      resultValidator: createAcceptingResultValidator(),
      commandExecutor: {
        async execute(command) {
          if (command.phase === 'discovery') {
            return { stdout: '[]', stderr: '', exitCode: 0 }
          }

          return { stdout: '{}', stderr: '', exitCode: 0 }
        },
      },
      wikiCompiler: {
        async compile() {
          return {
            pages: [
              {
                title: 'Index',
                pageType: 'index',
                summary: 'Index',
                relativePath: 'index.md',
                content: '# Index\n',
              },
            ],
          }
        },
      },
    })

    await workflowRunner.runTask(taskRecord.taskId)

    const detail = await taskStore.getTaskDetail(taskRecord.taskId)
    const taskDir = join(dataDir, 'tasks', taskRecord.taskId)
    const platform = detail.platforms.find((entry) => entry.platform === 'test')
    const markdownPages = platform.files.filter((page) => page.fileType === 'markdown')

    expect(await exists(join(taskDir, 'test', 'Same Title.md'))).toBe(true)
    expect(await exists(join(taskDir, 'test', 'Same Title-2.md'))).toBe(true)
    expect(markdownPages).toHaveLength(2)
  })
})

test('workflow fails without persisting platform artifacts when all items lack article content and transcript', async () => {
  await withTempDir(async (dataDir) => {
    const taskStore = createTaskStore({
      dataDir,
      generateTaskId: () => 'task_demo_all_items_filtered',
    })
    const taskRecord = await taskStore.createTask({
      query: 'AI Agent 行业资讯',
      requestId: 'req_all_items_filtered',
    })
    const workflowRunner = createWorkflowRunner({
      taskStore,
      sourceCatalog: {
        buildDiscoveryCommands() {
          return [
            {
              source: 'weibo',
              sourceKey: 'weibo.search',
              argv: ['opencli', 'weibo', 'search', 'AI Agent', '-f', 'json'],
              keyword: 'AI Agent',
              timeoutMs: 45000,
            },
          ]
        },
        parseDiscoveryOutput(commandRun) {
          return [
            {
              candidateId: 'cand_filtered',
              source: 'weibo',
              sourceKey: commandRun.sourceKey,
              contentType: 'post',
              title: '只有摘要的微博',
              url: 'https://weibo.com/filtered',
              snippet: '作者A',
              rank: 1,
              publishedAt: '2026-04-24 08:00',
              dedupeKey: 'https://weibo.com/filtered',
              discoveryCommandId: commandRun.commandId,
              raw: { url: 'https://weibo.com/filtered' },
            },
          ]
        },
        buildDetailCommands(candidates) {
          return candidates.map((candidate) => ({
            source: 'weibo',
            sourceKey: 'weibo.post',
            argv: ['opencli', 'weibo', 'post', candidate.url, '-f', 'json'],
            candidateId: candidate.candidateId,
            targetRef: candidate.url,
            contentType: 'post',
            timeoutMs: 45000,
          }))
        },
        normalizeItems({ taskId, candidates, detailRuns, createItemId }) {
          return candidates.map((candidate) => {
            const detailRun = detailRuns.find((entry) => entry.candidateId === candidate.candidateId)

            return {
              itemId: createItemId(),
              taskId,
              source: 'weibo',
              sourceKey: candidate.sourceKey,
              contentType: 'post',
              title: '只有摘要的微博',
              url: candidate.url,
              author: '作者A',
              publishedAt: candidate.publishedAt,
              snippet: '只有摘要，不该落盘',
              articleContent: null,
              transcript: null,
              metadata: { rank: 1 },
              discoveryCommandId: candidate.discoveryCommandId,
              detailCommandIds: detailRun ? [detailRun.commandId] : [],
              detailStatus: 'succeeded',
              rawRefs: { candidate: candidate.raw },
            }
          })
        },
      },
      planner: {
        async plan() {
          return {
            focusTopic: 'AI Agent',
            keywords: ['AI Agent 行业资讯'],
            sourcePlans: [
              {
                sourceKey: 'weibo.search',
                keywords: ['AI Agent 行业资讯'],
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
            score: 0.9,
            problems: [],
            keywordAdvice: [],
            sourceAdvice: [],
            retryReason: '',
          }
        },
      },
      commandExecutor: {
        async execute() {
          return {
            stdout: JSON.stringify([]),
            stderr: '',
            exitCode: 0,
          }
        },
      },
      wikiCompiler: {
        async compile() {
          throw new Error('wikiCompiler should not be called')
        },
      },
    })

    await workflowRunner.runTask(taskRecord.taskId)

    const nextTaskRecord = await taskStore.getTask(taskRecord.taskId)
    const detail = await taskStore.getTaskDetail(taskRecord.taskId)
    const taskDir = join(dataDir, 'tasks', taskRecord.taskId)

    expect(nextTaskRecord.status).toBe('failed')
    expect(nextTaskRecord.progress).toEqual({
      phase: 'failed',
      discoveryTotal: 1,
      discoveryDone: 1,
      detailTotal: 1,
      detailDone: 1,
      itemCount: 0,
    })
    expect(nextTaskRecord.itemIndex).toEqual([])
    expect(detail.platforms).toEqual([])
    expect(await exists(join(taskDir, 'weibo'))).toBe(false)
    expect(await exists(join(taskDir, 'wiki'))).toBe(false)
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
      resultValidator: createAcceptingResultValidator(),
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
              { field: 'transcript', value: 'AI Agent 视频 第一段字幕\n第二段字幕 '.repeat(5) },
            ]),
            stderr: '',
            exitCode: 0,
          }
        },
      },
      wikiCompiler: {
        async compile() {
          return {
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
      resultValidator: createAcceptingResultValidator(),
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
              { field: 'body', value: 'AI Agent 行业资讯 文章 这是文章正文内容 '.repeat(5) },
            ]),
            stderr: '',
            exitCode: 0,
          }
        },
      },
      wikiCompiler: {
        async compile() {
          return {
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

test('workflow compiles wiki with warnings when result validator times out after useful items exist', async () => {
  await withTempDir(async (dataDir) => {
    const taskStore = createTaskStore({
      dataDir,
      generateTaskId: () => 'task_validator_timeout_degraded',
    })
    const taskRecord = await taskStore.createTask({
      query: 'AI Agent 行业资讯',
      requestId: 'req_validator_timeout_degraded',
    })
    const workflowRunner = createWorkflowRunner({
      taskStore,
      sourceCatalog: createSourceCatalog(),
      planner: {
        async plan() {
          return {
            focusTopic: 'AI Agent',
            keywords: ['AI Agent 行业资讯'],
            sourcePlans: [
              {
                sourceKey: '36kr.search',
                keywords: ['AI Agent 行业资讯'],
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
            score: 0.9,
            problems: [],
            keywordAdvice: [],
            sourceAdvice: [],
            retryReason: '',
          }
        },
      },
      resultValidator: {
        async validate() {
          const error = new Error('Result validator timed out')
          error.code = 'RESULT_VALIDATOR_TIMEOUT'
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
                  title: 'AI Agent 行业资讯',
                  date: '2026-04-23',
                  url: 'https://36kr.com/p/1',
                },
              ]),
              stderr: '',
              exitCode: 0,
            }
          }

          return {
            stdout: JSON.stringify([
              { field: 'title', value: 'AI Agent 行业资讯' },
              { field: 'url', value: 'https://36kr.com/p/1' },
              { field: 'body', value: 'AI Agent 行业资讯 正文内容 '.repeat(20) },
            ]),
            stderr: '',
            exitCode: 0,
          }
        },
      },
      wikiCompiler: {
        async compile() {
          return {
            pages: [
              {
                title: 'Index',
                pageType: 'index',
                summary: 'Index',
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
    expect(nextTaskRecord.errors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: 'RESULT_VALIDATOR_TIMEOUT',
        }),
      ])
    )
    expect(nextTaskRecord.resultValidationAttempts.at(-1)).toEqual(
      expect.objectContaining({
        timedOut: true,
        decision: 'accept',
      })
    )
  })
})

test('workflow finalizes accepted items when result validation requests retry by default', async () => {
  await withTempDir(async (dataDir) => {
    const plannerCalls = []
    const validatorCalls = []
    const taskStore = createTaskStore({
      dataDir,
      generateTaskId: () => 'task_result_validation_retry',
    })
    const taskRecord = await taskStore.createTask({
      query: 'AI Agent 行业资讯和产品发布',
      requestId: 'req_result_validation_retry',
    })
    const workflowRunner = createWorkflowRunner({
      taskStore,
      sourceCatalog: createSourceCatalog(),
      planner: {
        async plan({ feedback, attempt }) {
          plannerCalls.push({ feedback, attempt })

          return {
            focusTopic: 'AI Agent',
            keywords:
              attempt === 1
                ? ['AI Agent 行业资讯']
                : ['AI Agent 行业资讯', 'AI Agent 产品发布'],
            sourcePlans: [
              {
                sourceKey: '36kr.search',
                keywords:
                  attempt === 1
                    ? ['AI Agent 行业资讯']
                    : ['AI Agent 行业资讯', 'AI Agent 产品发布'],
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
            score: 0.95,
            problems: [],
            keywordAdvice: [],
            sourceAdvice: [],
            retryReason: '',
          }
        },
      },
      resultValidator: {
        async validate({ attempt, items }) {
          validatorCalls.push({ attempt, itemCount: items.length })

          if (attempt === 1) {
            return {
              isSatisfied: false,
              satisfactionScore: 0.45,
              coverageScore: 0.5,
              missingAspects: ['缺少产品发布维度'],
              sourceGaps: ['来源单一'],
              retryKeywords: ['AI Agent 产品发布'],
              retrySourceAdvice: ['继续使用 36kr.search 补产品发布关键词'],
              retryReason: '抓取结果未覆盖产品发布维度',
              decision: 'retry',
              validatorStage: 'test',
            }
          }

          return {
            isSatisfied: true,
            satisfactionScore: 0.93,
            coverageScore: 0.91,
            missingAspects: [],
            sourceGaps: [],
            retryKeywords: [],
            retrySourceAdvice: [],
            retryReason: '',
            decision: 'accept',
            validatorStage: 'test',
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
              { field: 'body', value: 'AI Agent 行业资讯 产品发布 这是文章正文内容 '.repeat(5) },
            ]),
            stderr: '',
            exitCode: 0,
          }
        },
      },
      wikiCompiler: {
        async compile() {
          return {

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

    expect(plannerCalls).toHaveLength(1)
    expect(validatorCalls).toEqual([{ attempt: 1, itemCount: 1 }])
    expect(nextTaskRecord.status).toBe('completed_with_errors')
    expect(nextTaskRecord.retryCount).toBe(0)
    expect(nextTaskRecord.errors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: 'RESULT_VALIDATION_FAILED',
          message: '抓取结果未覆盖产品发布维度',
        }),
      ])
    )
    expect(nextTaskRecord.resultValidationAttempts).toHaveLength(1)
    expect(nextTaskRecord.resultValidationAttempts[0]).toEqual(
      expect.objectContaining({
        decision: 'retry',
        retryReason: '抓取结果未覆盖产品发布维度',
        retrySuppressed: true,
        retrySuppressedReason: 'result_validation_retry_limit_exhausted',
      })
    )
    expect(nextTaskRecord.nodeHistory.map((entry) => entry.node)).toEqual(
      expect.arrayContaining(['resultValidator', 'compileWiki'])
    )
  })
})

test('workflow compiles partial wiki when result validation retry budget is exhausted with accepted items', async () => {
  await withTempDir(async (dataDir) => {
    const wikiCompilerCalls = []
    const taskStore = createTaskStore({
      dataDir,
      publicBaseUrl: 'https://smart-search.local',
      generateTaskId: () => 'task_partial_wiki_after_validation_retry_exhausted',
    })
    const taskRecord = await taskStore.createTask({
      query: '最近 AI Agent 方向有哪些热门产品、文章和讨论？',
      requestId: 'req_partial_wiki_after_validation_retry_exhausted',
    })

    await taskStore.updateTask(taskRecord.taskId, (record) => ({
      ...record,
      retryCount: 2,
      maxRetryCount: 2,
    }))

    const workflowRunner = createWorkflowRunner({
      taskStore,
      sourceCatalog: createSourceCatalog(),
      planner: {
        async plan() {
          return {
            focusTopic: 'AI Agent',
            keywords: ['AI Agent 热门文章'],
            sourcePlans: [
              {
                sourceKey: '36kr.search',
                keywords: ['AI Agent 热门文章'],
                discoveryLimit: 1,
              },
            ],
          }
        },
      },
      evaluator: {
        async evaluate() {
          return {
            decision: 'accept',
            isMatch: true,
            score: 0.95,
            problems: [],
            keywordAdvice: [],
            sourceAdvice: [],
            retryTargets: [],
            retryReason: '',
          }
        },
      },
      resultValidator: {
        async validate() {
          return {
            isSatisfied: false,
            satisfactionScore: 0.31,
            coverageScore: 0.31,
            missingAspects: ['产品证据不足'],
            sourceGaps: ['产品证据不足'],
            retryKeywords: ['AI Agent 热门产品'],
            retrySourceAdvice: [],
            retryReason: '产品证据不足',
            decision: 'retry',
            validatorStage: 'test',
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
                  title: 'AI Agent 热门文章',
                  date: '2026-04-23',
                  url: 'https://36kr.com/p/partial-wiki',
                },
              ]),
              stderr: '',
              exitCode: 0,
            }
          }

          return {
            stdout: JSON.stringify([
              { field: 'title', value: 'AI Agent 热门文章' },
              { field: 'url', value: 'https://36kr.com/p/partial-wiki' },
              { field: 'body', value: 'AI Agent 热门文章 行业资讯 正文内容 '.repeat(5) },
            ]),
            stderr: '',
            exitCode: 0,
          }
        },
      },
      wikiCompiler: {
        async compile({ items }) {
          wikiCompilerCalls.push(items.map((item) => item.title))

          return {
            pages: [
              {
                title: 'Index',
                pageType: 'index',
                summary: 'Partial wiki index',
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
    const manifestPath = join(dataDir, 'tasks', taskRecord.taskId, 'wiki', 'manifest.json')

    expect(wikiCompilerCalls).toEqual([['AI Agent 热门文章']])
    expect(await exists(manifestPath)).toBe(true)
    expect(nextTaskRecord.status).toBe('completed_with_errors')
    expect(nextTaskRecord.progress.phase).toBe('completed_with_errors')
    expect(nextTaskRecord.resultValidationAttempts).toEqual([
      expect.objectContaining({
        decision: 'retry',
        retryReason: '产品证据不足',
      }),
    ])
    expect(nextTaskRecord.errors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: 'RESULT_VALIDATION_FAILED',
          message: '产品证据不足',
        }),
      ])
    )
    expect(nextTaskRecord.nodeHistory.map((entry) => entry.node)).toContain('compileWiki')
    expect(nextTaskRecord.nodeHistory.map((entry) => entry.node)).not.toContain('failTask')
  })
})

test('workflow accumulates accepted detail items across result validation retries', async () => {
  await withTempDir(async (dataDir) => {
    const validatorCalls = []
    const wikiCompilerCalls = []
    const taskStore = createTaskStore({
      dataDir,
      generateTaskId: () => 'task_retry_accumulates_items',
    })
    const taskRecord = await taskStore.createTask({
      query: 'AI Agent 行业资讯和产品发布',
      requestId: 'req_retry_accumulates_items',
    })
    const sourceCatalog = {
      buildDiscoveryCommands(plan) {
        const keyword = plan.keywords.at(-1)

        return [
          {
            source: 'test',
            sourceKey: 'test.search',
            argv: ['opencli', 'test', 'search', keyword],
            keyword,
            timeoutMs: 45000,
          },
        ]
      },
      parseDiscoveryOutput(commandRun) {
        const isSecondRound = commandRun.keyword === 'AI Agent 产品发布'

        return [
          {
            candidateId: isSecondRound ? 'cand_product' : 'cand_industry',
            source: 'test',
            sourceKey: commandRun.sourceKey,
            contentType: 'article',
            title: isSecondRound ? 'AI Agent 产品发布' : 'AI Agent 行业资讯',
            url: isSecondRound
              ? 'https://example.com/product'
              : 'https://example.com/industry',
            discoveryCommandId: commandRun.commandId,
            raw: {},
          },
        ]
      },
      buildDetailCommands(candidates) {
        return candidates.map((candidate) => ({
          source: 'test',
          sourceKey: 'test.detail',
          argv: ['opencli', 'test', 'detail', candidate.candidateId],
          candidateId: candidate.candidateId,
          targetRef: candidate.url,
          contentType: 'article',
          timeoutMs: 45000,
        }))
      },
      normalizeItems({ taskId, candidates, detailRuns, createItemId }) {
        return candidates.map((candidate) => {
          const detailRun = detailRuns.find((entry) => entry.candidateId === candidate.candidateId)
          const isProduct = candidate.candidateId === 'cand_product'

          return {
            itemId: createItemId(),
            taskId,
            source: 'test',
            sourceKey: candidate.sourceKey,
            contentType: 'article',
            title: isProduct ? 'AI Agent 产品发布' : 'AI Agent 行业资讯',
            url: candidate.url,
            articleContent: isProduct
              ? 'AI Agent 产品发布 新品发布 企业智能体 正文内容 '.repeat(20)
              : 'AI Agent 行业资讯 行业动态 企业智能体 正文内容 '.repeat(20),
            transcript: null,
            detailStatus: 'succeeded',
            discoveryCommandId: candidate.discoveryCommandId,
            detailCommandIds: detailRun ? [detailRun.commandId] : [],
            rawRefs: { candidate: candidate.raw },
          }
        })
      },
    }
    const workflowRunner = createWorkflowRunner({
      taskStore,
      resultValidationRetryLimit: 1,
      sourceCatalog,
      planner: {
        async plan({ attempt }) {
          return {
            focusTopic: 'AI Agent',
            keywords:
              attempt === 1
                ? ['AI Agent 行业资讯']
                : ['AI Agent 产品发布'],
            sourcePlans: [
              {
                sourceKey: 'test.search',
                keywords:
                  attempt === 1
                    ? ['AI Agent 行业资讯']
                    : ['AI Agent 产品发布'],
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
            score: 0.9,
            problems: [],
            keywordAdvice: [],
            sourceAdvice: [],
            retryReason: '',
          }
        },
      },
      resultValidator: {
        async validate({ attempt, items, evidencePackage }) {
          validatorCalls.push({
            attempt,
            itemCount: items.length,
            acceptedItemCount: evidencePackage.roundStats.acceptedItemCount,
          })

          if (attempt === 1) {
            return {
              isSatisfied: false,
              satisfactionScore: 0.5,
              coverageScore: 0.5,
              missingAspects: ['缺少产品发布'],
              sourceGaps: [],
              retryKeywords: ['AI Agent 产品发布'],
              retrySourceAdvice: [],
              retryReason: '需要补充产品发布',
              decision: 'retry',
              validatorStage: 'test',
            }
          }

          return {
            isSatisfied: true,
            satisfactionScore: 0.93,
            coverageScore: 0.91,
            missingAspects: [],
            sourceGaps: [],
            retryKeywords: [],
            retrySourceAdvice: [],
            retryReason: '',
            decision: 'accept',
            validatorStage: 'test',
          }
        },
      },
      commandExecutor: {
        async execute(command) {
          if (command.phase === 'discovery') {
            return { stdout: '[]', stderr: '', exitCode: 0 }
          }

          return { stdout: '{}', stderr: '', exitCode: 0 }
        },
      },
      wikiCompiler: {
        async compile({ items }) {
          wikiCompilerCalls.push(items.map((item) => item.title))

          return {
            pages: [
              {
                title: 'Index',
                pageType: 'index',
                summary: 'Index',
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

    expect(validatorCalls).toEqual([
      { attempt: 1, itemCount: 1, acceptedItemCount: 1 },
      { attempt: 2, itemCount: 2, acceptedItemCount: 2 },
    ])
    expect(wikiCompilerCalls).toHaveLength(1)
    expect(wikiCompilerCalls[0]).toHaveLength(2)
    expect(wikiCompilerCalls[0]).toEqual(
      expect.arrayContaining(['AI Agent 行业资讯', 'AI Agent 产品发布'])
    )
    expect(nextTaskRecord.itemIndex).toEqual([
      expect.objectContaining({
        title: 'AI Agent 行业资讯',
        url: 'https://example.com/industry',
      }),
      expect.objectContaining({
        title: 'AI Agent 产品发布',
        url: 'https://example.com/product',
      }),
    ])
  })
})

test('workflow removes stale rejected decisions when the same url is accepted on retry', async () => {
  await withTempDir(async (dataDir) => {
    const validatorCalls = []
    const taskStore = createTaskStore({
      dataDir,
      generateTaskId: () => 'task_retry_clears_stale_rejection',
    })
    const taskRecord = await taskStore.createTask({
      query: 'AI Agent 行业资讯',
      requestId: 'req_retry_clears_stale_rejection',
    })
    const workflowRunner = createWorkflowRunner({
      taskStore,
      resultValidationRetryLimit: 1,
      sourceCatalog: {
        buildDiscoveryCommands(plan) {
          return [
            {
              source: 'test',
              sourceKey: 'test.search',
              argv: ['opencli', 'test', 'search', plan.focusTopic],
              keyword: plan.focusTopic,
              timeoutMs: 45000,
            },
          ]
        },
        parseDiscoveryOutput(commandRun) {
          return [
            {
              candidateId: 'cand_shared',
              source: 'test',
              sourceKey: commandRun.sourceKey,
              contentType: 'article',
              title: 'AI Agent 行业资讯',
              url: 'https://example.com/shared',
              discoveryCommandId: commandRun.commandId,
              raw: {},
            },
          ]
        },
        buildDetailCommands(candidates) {
          return candidates.map((candidate) => ({
            source: 'test',
            sourceKey: 'test.detail',
            argv: ['opencli', 'test', 'detail', candidate.candidateId],
            candidateId: candidate.candidateId,
            targetRef: candidate.url,
            contentType: 'article',
            timeoutMs: 45000,
          }))
        },
        normalizeItems({ taskId, candidates, detailRuns, createItemId }) {
          return candidates.map((candidate) => {
            const detailRun = detailRuns.find((entry) => entry.candidateId === candidate.candidateId)

            return {
              itemId: createItemId(),
              taskId,
              source: 'test',
              sourceKey: candidate.sourceKey,
              contentType: 'article',
              title: 'AI Agent 行业资讯',
              url: candidate.url,
              articleContent: 'AI Agent 行业资讯 企业智能体 正文内容 '.repeat(20),
              transcript: null,
              detailStatus: 'succeeded',
              discoveryCommandId: candidate.discoveryCommandId,
              detailCommandIds: detailRun ? [detailRun.commandId] : [],
              rawRefs: { candidate: candidate.raw },
            }
          })
        },
      },
      planner: {
        async plan({ attempt }) {
          return {
            focusTopic: attempt === 1 ? 'Unrelated Topic' : 'AI Agent',
            keywords:
              attempt === 1
                ? ['Unrelated Topic']
                : ['AI Agent 行业资讯'],
            sourcePlans: [
              {
                sourceKey: 'test.search',
                keywords:
                  attempt === 1
                    ? ['Unrelated Topic']
                    : ['AI Agent 行业资讯'],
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
            score: 0.9,
            problems: [],
            keywordAdvice: [],
            sourceAdvice: [],
            retryReason: '',
          }
        },
      },
      itemQualityGate({ plan, item, seenUrls }) {
        if (plan.focusTopic === 'Unrelated Topic') {
          return {
            itemId: item.itemId,
            decision: 'reject',
            accepted: false,
            score: 0,
            reasons: ['LOW_RELEVANCE'],
            matchedKeywords: [],
            contentLength: item.articleContent.length,
            url: item.url,
          }
        }

        return {
          itemId: item.itemId,
          decision: 'accept',
          accepted: !seenUrls.has(item.url),
          score: 1,
          reasons: seenUrls.has(item.url) ? ['DUPLICATE_URL'] : [],
          matchedKeywords: ['AI Agent 行业资讯'],
          contentLength: item.articleContent.length,
          url: item.url,
        }
      },
      resultValidator: {
        async validate({ attempt, items, evidencePackage }) {
          validatorCalls.push({
            attempt,
            itemCount: items.length,
            acceptedItemCount: evidencePackage.roundStats.acceptedItemCount,
            rejectedItemCount: evidencePackage.roundStats.rejectedItemCount,
          })

          if (attempt === 1) {
            return {
              isSatisfied: false,
              satisfactionScore: 0.4,
              coverageScore: 0.4,
              missingAspects: ['需要可用结果'],
              sourceGaps: [],
              retryKeywords: ['AI Agent 行业资讯'],
              retrySourceAdvice: [],
              retryReason: '首轮结果被质量门拒绝',
              decision: 'retry',
              validatorStage: 'test',
            }
          }

          return {
            isSatisfied: true,
            satisfactionScore: 0.93,
            coverageScore: 0.91,
            missingAspects: [],
            sourceGaps: [],
            retryKeywords: [],
            retrySourceAdvice: [],
            retryReason: '',
            decision: 'accept',
            validatorStage: 'test',
          }
        },
      },
      commandExecutor: {
        async execute(command) {
          if (command.phase === 'discovery') {
            return { stdout: '[]', stderr: '', exitCode: 0 }
          }

          return { stdout: '{}', stderr: '', exitCode: 0 }
        },
      },
      wikiCompiler: {
        async compile() {
          return {
            pages: [
              {
                title: 'Index',
                pageType: 'index',
                summary: 'Index',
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
    const taskDir = join(dataDir, 'tasks', taskRecord.taskId)
    const agentLog = JSON.parse(await readFile(join(taskDir, 'run', 'agent-log.json'), 'utf8'))

    expect(nextTaskRecord.itemIndex).toEqual([
      expect.objectContaining({
        title: 'AI Agent 行业资讯',
        url: 'https://example.com/shared',
      }),
    ])
    expect(agentLog.itemDecisions.some((item) => item.url === 'https://example.com/shared')).toBe(false)
    expect(agentLog.summary.rejectedItemCount).toBe(0)
    expect(validatorCalls).toEqual([
      { attempt: 1, itemCount: 0, acceptedItemCount: 0, rejectedItemCount: 1 },
      { attempt: 2, itemCount: 1, acceptedItemCount: 1, rejectedItemCount: 0 },
    ])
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

test('workflow deduplicates equivalent discovery commands before execution', async () => {
  await withTempDir(async (dataDir) => {
    const executedCommands = []
    const taskStore = createTaskStore({
      dataDir,
      publicBaseUrl: 'https://smart-search.local',
      generateTaskId: () => 'task_duplicate_discovery_commands',
    })
    const taskRecord = await taskStore.createTask({
      query: 'AI Agent 行业资讯',
      requestId: 'req_duplicate_discovery_commands',
    })
    const workflowRunner = createWorkflowRunner({
      taskStore,
      sourceCatalog: {
        buildDiscoveryCommands() {
          return [
            {
              source: 'demo',
              sourceKey: 'demo.search',
              argv: ['demo-search', 'AI Agent'],
              keyword: 'AI Agent',
            },
            {
              source: 'demo',
              sourceKey: 'demo.search',
              argv: ['demo-search', 'AI Agent'],
              keyword: 'AI Agent',
            },
          ]
        },
        parseDiscoveryOutput() {
          return [
            {
              candidateId: 'candidate_duplicate_command',
              source: 'demo',
              sourceKey: 'demo.search',
              title: 'AI Agent 行业资讯',
              url: 'https://example.com/agent-news',
            },
          ]
        },
        buildDetailCommands(candidates) {
          return candidates.map((candidate) => ({
            source: 'demo',
            sourceKey: 'demo.article',
            argv: ['demo-read', candidate.url],
            candidateId: candidate.candidateId,
            targetRef: candidate.url,
          }))
        },
        normalizeItems({ taskId, candidates, detailRuns, createItemId }) {
          return candidates.map((candidate) => ({
            itemId: createItemId(),
            taskId,
            source: 'demo',
            sourceKey: 'demo.article',
            title: candidate.title,
            url: candidate.url,
            contentType: 'article',
            detailStatus: 'fetched',
            articleContent: 'AI Agent 行业资讯正文，覆盖产品、市场、动态与趋势。',
            discoveryCommandId: 'cmd_discovery_demo',
            detailCommandIds: detailRuns.map((run) => run.commandId),
          }))
        },
      },
      planner: {
        async plan() {
          return {
            focusTopic: 'AI Agent',
            keywords: ['AI Agent 行业资讯'],
            sourcePlans: [
              {
                sourceKey: 'demo.search',
                keywords: ['AI Agent'],
                discoveryLimit: 2,
              },
            ],
          }
        },
      },
      evaluator: {
        async evaluate() {
          return {
            isMatch: true,
            score: 0.9,
            problems: [],
            keywordAdvice: [],
            sourceAdvice: [],
            retryReason: '',
            decision: 'accept',
          }
        },
      },
      resultValidator: createAcceptingResultValidator(),
      commandExecutor: {
        async execute(command) {
          executedCommands.push(command)

          return {
            stdout:
              command.phase === 'discovery'
                ? '[{"title":"AI Agent 行业资讯"}]'
                : '{"title":"AI Agent 行业资讯"}',
            stderr: '',
            exitCode: 0,
            durationMs: 1,
          }
        },
      },
      wikiCompiler: {
        async compile() {
          return {
            pages: [
              {
                title: 'Index',
                pageType: 'index',
                summary: '入口页',
                relativePath: 'index.md',
                content: '# Index\n',
              },
            ],
          }
        },
      },
    })

    await workflowRunner.runTask(taskRecord.taskId)

    expect(executedCommands.filter((command) => command.phase === 'discovery')).toHaveLength(1)
  })
})

test('workflow skips remaining discovery commands after repeated source failures', async () => {
  await withTempDir(async (dataDir) => {
    const executedCommands = []
    const taskStore = createTaskStore({
      dataDir,
      generateTaskId: () => 'task_discovery_source_failure_threshold',
    })
    const taskRecord = await taskStore.createTask({
      query: 'AI Agent 行业资讯',
      requestId: 'req_discovery_source_failure_threshold',
    })
    const workflowRunner = createWorkflowRunner({
      taskStore,
      discoveryConcurrency: 1,
      sourceFailureThreshold: 2,
      sourceCatalog: {
        buildDiscoveryCommands() {
          return Array.from({ length: 4 }, (_, index) => ({
            source: 'slow-source',
            sourceKey: 'slow-source.search',
            argv: ['opencli', 'slow-source', 'search', String(index + 1)],
            keyword: `AI Agent ${index + 1}`,
          }))
        },
        parseDiscoveryOutput() {
          return []
        },
        buildDetailCommands() {
          return []
        },
        normalizeItems() {
          return []
        },
      },
      planner: {
        async plan() {
          return {
            focusTopic: 'AI Agent',
            keywords: ['AI Agent 行业资讯'],
            sourcePlans: [
              {
                sourceKey: 'slow-source.search',
                keywords: ['AI Agent 行业资讯'],
                discoveryLimit: 4,
              },
            ],
          }
        },
      },
      evaluator: {
        async evaluate() {
          return {
            decision: 'accept',
            isMatch: true,
            score: 0.9,
            problems: [],
            keywordAdvice: [],
            sourceAdvice: [],
            retryReason: '',
          }
        },
      },
      resultValidator: createAcceptingResultValidator(),
      commandExecutor: {
        async execute(command) {
          executedCommands.push(command)

          return {
            stdout: '',
            stderr: 'upstream unavailable',
            exitCode: 1,
            durationMs: 5,
          }
        },
      },
      wikiCompiler: {
        async compile() {
          throw new Error('wikiCompiler should not run without items')
        },
      },
    })

    await workflowRunner.runTask(taskRecord.taskId)

    const nextTaskRecord = await taskStore.getTask(taskRecord.taskId)

    expect(executedCommands).toHaveLength(2)
    expect(nextTaskRecord.discoveryCommands.map((command) => command.status)).toEqual([
      'failed',
      'failed',
      'skipped',
      'skipped',
    ])
    expect(nextTaskRecord.errors.filter((error) => error.code === 'DISCOVERY_COMMAND_FAILED')).toHaveLength(2)
  })
})

test('workflow skips remaining detail commands after repeated source failures', async () => {
  await withTempDir(async (dataDir) => {
    let executedDetailCount = 0
    const taskStore = createTaskStore({
      dataDir,
      generateTaskId: () => 'task_detail_source_failure_threshold',
    })
    const taskRecord = await taskStore.createTask({
      query: 'AI Agent 行业资讯',
      requestId: 'req_detail_source_failure_threshold',
    })
    const workflowRunner = createWorkflowRunner({
      taskStore,
      detailConcurrency: 1,
      sourceFailureThreshold: 2,
      sourceCatalog: {
        buildDiscoveryCommands() {
          return [
            {
              source: 'demo',
              sourceKey: 'demo.search',
              argv: ['opencli', 'demo', 'search'],
              keyword: 'AI Agent',
            },
          ]
        },
        parseDiscoveryOutput(commandRun) {
          return Array.from({ length: 4 }, (_, index) => ({
            candidateId: `cand_detail_fail_${index + 1}`,
            source: 'demo',
            sourceKey: commandRun.sourceKey,
            contentType: 'article',
            title: `AI Agent 行业资讯 ${index + 1}`,
            url: `https://example.com/detail-fail-${index + 1}`,
            discoveryCommandId: commandRun.commandId,
            raw: {},
          }))
        },
        buildDetailCommands(candidates) {
          return candidates.map((candidate) => ({
            source: 'demo',
            sourceKey: 'demo.detail',
            argv: ['opencli', 'demo', 'detail', candidate.candidateId],
            candidateId: candidate.candidateId,
            targetRef: candidate.url,
          }))
        },
        normalizeItems() {
          return []
        },
      },
      planner: {
        async plan() {
          return {
            focusTopic: 'AI Agent',
            keywords: ['AI Agent 行业资讯'],
            sourcePlans: [
              {
                sourceKey: 'demo.search',
                keywords: ['AI Agent 行业资讯'],
                discoveryLimit: 4,
              },
            ],
          }
        },
      },
      evaluator: {
        async evaluate() {
          return {
            decision: 'accept',
            isMatch: true,
            score: 0.9,
            problems: [],
            keywordAdvice: [],
            sourceAdvice: [],
            retryReason: '',
          }
        },
      },
      resultValidator: createAcceptingResultValidator(),
      commandExecutor: {
        async execute(command) {
          if (command.phase === 'discovery') {
            return { stdout: '[{}]', stderr: '', exitCode: 0, durationMs: 1 }
          }

          executedDetailCount += 1
          return {
            stdout: '',
            stderr: 'detail source unavailable',
            exitCode: 1,
            durationMs: 5,
          }
        },
      },
      wikiCompiler: {
        async compile() {
          throw new Error('wikiCompiler should not run without items')
        },
      },
    })

    await workflowRunner.runTask(taskRecord.taskId)

    const nextTaskRecord = await taskStore.getTask(taskRecord.taskId)

    expect(executedDetailCount).toBe(2)
    expect(nextTaskRecord.detailCommands.map((command) => command.status)).toEqual([
      'failed',
      'failed',
      'skipped',
      'skipped',
    ])
    expect(nextTaskRecord.errors.filter((error) => error.code === 'DETAIL_COMMAND_FAILED')).toHaveLength(2)
  })
})

test('workflow records thrown command execution as a failed command run', async () => {
  await withTempDir(async (dataDir) => {
    const taskStore = createTaskStore({
      dataDir,
      generateTaskId: () => 'task_thrown_command_execution',
    })
    const taskEvents = createTaskEventHub({
      dataDir,
      now: () => '2026-05-05T10:00:00.000Z',
      generateEventId: () => `evt_${crypto.randomUUID().slice(0, 8)}`,
    })
    const taskRecord = await taskStore.createTask({
      query: 'AI Agent 行业资讯',
      requestId: 'req_thrown_command_execution',
    })
    const workflowRunner = createWorkflowRunner({
      taskStore,
      taskEvents,
      sourceCatalog: {
        buildDiscoveryCommands() {
          return [
            {
              source: 'demo',
              sourceKey: 'demo.search',
              argv: ['demo-search', 'AI Agent'],
              keyword: 'AI Agent',
            },
          ]
        },
        parseDiscoveryOutput() {
          throw new Error('failed commands should not be parsed')
        },
        buildDetailCommands() {
          return []
        },
        normalizeItems() {
          return []
        },
      },
      planner: {
        async plan() {
          return {
            focusTopic: 'AI Agent',
            keywords: ['AI Agent 行业资讯'],
            sourcePlans: [
              {
                sourceKey: 'demo.search',
                keywords: ['AI Agent'],
                discoveryLimit: 1,
              },
            ],
          }
        },
      },
      evaluator: {
        async evaluate() {
          return {
            decision: 'accept',
            isMatch: true,
            score: 0.9,
            problems: [],
            keywordAdvice: [],
            sourceAdvice: [],
            retryReason: '',
          }
        },
      },
      commandExecutor: {
        async execute() {
          throw new Error('opencli unavailable')
        },
      },
      wikiCompiler: {
        async compile() {
          throw new Error('wikiCompiler should not be called')
        },
      },
    })

    await workflowRunner.runTask(taskRecord.taskId)

    const nextTaskRecord = await taskStore.getTask(taskRecord.taskId)
    const events = await taskEvents.listEvents(taskRecord.taskId)
    const taskDir = join(dataDir, 'tasks', taskRecord.taskId)
    const agentLog = JSON.parse(await readFile(join(taskDir, 'run', 'agent-log.json'), 'utf8'))
    const runDirFiles = (await readdir(join(taskDir, 'run'))).sort()

    expect(nextTaskRecord.status).toBe('failed')
    expect(runDirFiles).toEqual(['agent-log.json'])
    expect(agentLog.commandFailures).toEqual([
      expect.objectContaining({
        commandId: expect.any(String),
        sourceKey: 'demo.search',
        phase: 'discovery',
        exitCode: 1,
        stderr: expect.stringContaining('opencli unavailable'),
        opencliError: expect.objectContaining({
          message: expect.stringContaining('opencli unavailable'),
        }),
      }),
    ])
    expect(nextTaskRecord.discoveryCommands).toEqual([
      expect.objectContaining({
        sourceKey: 'demo.search',
        status: 'failed',
        exitCode: 1,
        stdout: '',
        stderr: expect.stringContaining('opencli unavailable'),
      }),
    ])
    expect(nextTaskRecord.errors).toContainEqual(
      expect.objectContaining({
        code: 'DISCOVERY_COMMAND_FAILED',
        sourceKey: 'demo.search',
        message: expect.stringContaining('opencli unavailable'),
      })
    )
    expect(events).toContainEqual(
      expect.objectContaining({
        type: 'tool.call.failed',
        payload: expect.objectContaining({
          status: 'failed',
          errorSummary: expect.stringContaining('opencli unavailable'),
        }),
      })
    )
    expect(events).toContainEqual(
      expect.objectContaining({
        type: 'command.completed',
        payload: expect.objectContaining({
          sourceKey: 'demo.search',
          status: 'failed',
          stderrPreview: expect.stringContaining('opencli unavailable'),
        }),
      })
    )
  })
})
