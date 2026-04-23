import { join } from 'node:path'
import { createTaskStore } from '../lib/task-store.js'
import { createWikiCompiler } from '../lib/wiki-compiler.js'
import { createWorkflowRunner } from '../agents/workflow.js'

function buildDefaultDataDir() {
  return join(process.cwd(), 'data')
}

export function createSearchService({
  dataDir = buildDefaultDataDir(),
  publicBaseUrl,
  wikiCompileTimeoutMs,
  taskStore = createTaskStore({ dataDir, publicBaseUrl }),
  createWikiCompilerImpl = createWikiCompiler,
  createWorkflowRunnerImpl = createWorkflowRunner,
  workflowRunner = createWorkflowRunnerImpl({
    taskStore,
    wikiCompiler: createWikiCompilerImpl({ timeoutMs: wikiCompileTimeoutMs }),
  }),
  scheduleTask = queueMicrotask,
} = {}) {
  async function createTask({ query, requestId }) {
    const taskRecord = await taskStore.createTask({ query, requestId })

    scheduleTask(async () => {
      try {
        await workflowRunner.runTask(taskRecord.taskId)
      } catch (error) {
        const latestTask = await taskStore.getTask(taskRecord.taskId)

        if (latestTask?.status !== 'failed') {
          await taskStore.appendError(taskRecord.taskId, {
            code: error?.code ?? 'WORKFLOW_RUN_FAILED',
            message: error?.message ?? 'Workflow runner failed',
            createdAt: new Date().toISOString(),
          })
          await taskStore.updateTask(taskRecord.taskId, (currentTaskRecord) => {
            const finishedAt = new Date().toISOString()

            currentTaskRecord.status = 'failed'
            currentTaskRecord.finishedAt = finishedAt
            currentTaskRecord.activeNode = null
            currentTaskRecord.lastEventAt = finishedAt
            currentTaskRecord.progress = {
              ...currentTaskRecord.progress,
              phase: 'failed',
            }
            return currentTaskRecord
          })
        }
      }
    })

    return {
      taskId: taskRecord.taskId,
      status: taskRecord.status,
      pollUrl: `/api/search/${taskRecord.taskId}`,
    }
  }

  async function getTask(taskId) {
    return taskStore.getTaskSummary(taskId)
  }

  async function getTaskDetail(taskId) {
    return taskStore.getTaskDetail(taskId)
  }

  return {
    createTask,
    getTask,
    getTaskDetail,
    taskStore,
    workflowRunner,
  }
}
