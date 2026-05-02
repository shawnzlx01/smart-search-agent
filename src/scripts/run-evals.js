import { join } from 'node:path'
import { createEvalRunner } from '../lib/eval-runner.js'
import { createSearchService } from '../services/search-service.js'

function calculateLatencyMs(task) {
  const startedAt = task?.startedAt ?? task?.createdAt
  const finishedAt = task?.finishedAt ?? task?.lastEventAt

  if (!startedAt || !finishedAt) {
    return null
  }

  const latencyMs = Date.parse(finishedAt) - Date.parse(startedAt)

  return Number.isNaN(latencyMs) ? null : Math.max(0, latencyMs)
}

function countSources(itemIndex) {
  return new Set((Array.isArray(itemIndex) ? itemIndex : []).map((item) => item.sourceKey)).size
}

function buildCaseResult(task) {
  const latestPlanEval = Array.isArray(task.evaluationAttempts)
    ? task.evaluationAttempts.at(-1)
    : null
  const latestValidation = Array.isArray(task.resultValidationAttempts)
    ? task.resultValidationAttempts.at(-1)
    : null

  return {
    taskId: task.taskId,
    finalStatus: task.status,
    retryCount: task.retryCount,
    plannerAttemptCount: Array.isArray(task.plannerAttempts) ? task.plannerAttempts.length : 0,
    planPassed: latestPlanEval?.isMatch === true,
    postCrawlPassed: latestValidation?.decision === 'accept',
    satisfactionScore: latestValidation?.satisfactionScore ?? null,
    coverageScore: latestValidation?.coverageScore ?? null,
    itemCount: task.itemCount ?? 0,
    sourceDiversity: countSources(task.itemIndex),
    latencyMs: calculateLatencyMs(task),
    reportUrl: task.artifacts?.reportUrl ?? null,
  }
}

async function runWorkflowCase(searchService, evalCase) {
  const taskRecord = await searchService.taskStore.createTask({
    query: evalCase.query,
    requestId: `eval_${evalCase.caseId}`,
  })

  await searchService.workflowRunner.runTask(taskRecord.taskId)

  return buildCaseResult(await searchService.taskStore.getTask(taskRecord.taskId))
}

const dataDir = process.env.EVAL_DATA_DIR || join(process.cwd(), 'evals', 'runs')
const searchService = createSearchService({ dataDir })
const runner = createEvalRunner({
  async runCase(evalCase) {
    return runWorkflowCase(searchService, evalCase)
  },
})
const report = await runner.run()

console.log(JSON.stringify({ message: 'eval_completed', summary: report.summary }, null, 2))
