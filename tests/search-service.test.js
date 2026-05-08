import { expect, test } from 'bun:test'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createSearchService } from '../src/services/search-service.js'
import { createTaskStore } from '../src/lib/task-store.js'

async function withTempDir(run) {
  const dir = await mkdtemp(join(tmpdir(), 'smart-search-agent-service-'))

  try {
    await run(dir)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

test('createTask persists a queued task and schedules the workflow', async () => {
  await withTempDir(async (dataDir) => {
    const taskRuns = []
    const taskStore = createTaskStore({ dataDir })
    const searchService = createSearchService({
      taskStore,
      workflowRunner: {
        async runTask(taskId) {
          taskRuns.push(taskId)
        },
      },
      scheduleTask(run) {
        return run()
      },
    })

    const task = await searchService.createTask({
      query: 'AI 视频生成',
      requestId: 'req_service_create',
    })
    const taskPath = join(dataDir, 'tasks', task.taskId, 'task.json')
    const taskRecord = JSON.parse(await readFile(taskPath, 'utf8'))

    expect(task).toEqual({
      taskId: task.taskId,
      status: 'queued',
      pollUrl: `/api/search/${task.taskId}`,
    })
    expect(taskRecord.query).toBe('AI 视频生成')
    expect(taskRecord.requestId).toBe('req_service_create')
    expect(taskRecord.status).toBe('queued')
    expect(taskRecord.progress).toEqual({
      phase: 'queued',
      discoveryTotal: 0,
      discoveryDone: 0,
      detailTotal: 0,
      detailDone: 0,
      itemCount: 0,
    })
    expect(taskRuns).toEqual([task.taskId])
  })
})

test('getTask returns null for a missing task', async () => {
  await withTempDir(async (dataDir) => {
    const taskStore = createTaskStore({ dataDir })
    const searchService = createSearchService({
      taskStore,
      workflowRunner: {
        async runTask() {},
      },
    })

    const task = await searchService.getTask('task_missing')

    expect(task).toBeNull()
  })
})

test('createSearchService wires wiki compile timeout and selection config into collaborators', async () => {
  await withTempDir(async (dataDir) => {
    const taskStore = createTaskStore({ dataDir })
    const createWikiCompilerCalls = []
    const createWorkflowRunnerCalls = []
    const workflowRunner = {
      async runTask() {},
    }

    const searchService = createSearchService({
      taskStore,
      workflowDebugLogs: true,
      wikiCompileEnabled: true,
      wikiCompileTimeoutMs: 900000,
      wikiCompileMaxItems: 12,
      wikiSourceMaxChars: 12000,
      createWikiCompilerImpl(options) {
        createWikiCompilerCalls.push(options)
        return { compile: async () => ({ pages: [] }) }
      },
      createWorkflowRunnerImpl(options) {
        createWorkflowRunnerCalls.push(options)
        return workflowRunner
      },
    })

    expect(searchService.workflowRunner).toBe(workflowRunner)
    expect(createWikiCompilerCalls).toEqual([
      {
        timeoutMs: 900000,
        maxSourceChars: 12000,
      },
    ])
    expect(createWorkflowRunnerCalls).toEqual([
      expect.objectContaining({
        taskStore,
        wikiCompiler: expect.any(Object),
        wikiCompileEnabled: true,
        wikiCompileMaxItems: 12,
      }),
    ])
  })
})
