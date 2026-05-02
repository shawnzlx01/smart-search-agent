import { END, START, StateGraph, StateSchema } from '@langchain/langgraph'
import { z } from 'zod'
import { createPlannerAgent } from './planner.js'
import { createEvaluatorAgent } from './evaluator.js'
import { createResultValidatorAgent } from './result-validator.js'
import { createCommandExecutor } from '../lib/command-executor.js'
import { createSourceCatalog } from '../lib/source-catalog.js'
import { createWikiCompiler } from '../lib/wiki-compiler.js'
import { DEFAULT_WIKI_COMPILE_MAX_ITEMS } from '../lib/wiki-defaults.js'
import { selectWikiItems } from '../lib/wiki-item-selector.js'
import { buildRunScore, renderRunReport } from '../lib/run-report.js'
import { evaluateItemQuality } from '../lib/item-quality-gate.js'
import { buildResultEvidencePackage } from '../lib/result-evidence-package.js'

const workflowStateSchema = new StateSchema({
  taskId: z.string(),
  requestId: z.string().nullable().default(null),
  query: z.string(),
  retryCount: z.number().int().default(0),
  maxRetryCount: z.number().int().default(2),
  continueWithoutEvaluation: z.boolean().default(false),
  feedback: z.any().nullable().default(null),
  plannerAttempts: z.array(z.any()).default(() => []),
  evaluationAttempts: z.array(z.any()).default(() => []),
  resultValidationAttempts: z.array(z.any()).default(() => []),
  activePlan: z.any().nullable().default(null),
  discoveryCommands: z.array(z.any()).default(() => []),
  discoveryCandidates: z.array(z.any()).default(() => []),
  detailCommands: z.array(z.any()).default(() => []),
  detailRuns: z.array(z.any()).default(() => []),
  items: z.array(z.any()).default(() => []),
  rejectedItems: z.array(z.any()).default(() => []),
  evidencePackage: z.any().nullable().default(null),
  itemIndex: z.array(z.any()).default(() => []),
  traceEvents: z.array(z.any()).default(() => []),
  errors: z.array(z.any()).default(() => []),
  finalStatus: z.string().default('queued'),
})

const MIN_USABLE_PLAN_EVALUATION_SCORE = 0.6

function createCommandId(phase) {
  return `cmd_${phase}_${crypto.randomUUID().slice(0, 8)}`
}

function createItemId() {
  return `item_${crypto.randomUUID().slice(0, 8)}`
}

function dedupeCandidates(candidates) {
  const seenKeys = new Set()

  return candidates.filter((candidate) => {
    const dedupeKey =
      candidate.dedupeKey ??
      candidate.url ??
      `${candidate.sourceKey}:${candidate.title}:${candidate.rank ?? 0}`

    if (seenKeys.has(dedupeKey)) {
      return false
    }

    seenKeys.add(dedupeKey)
    return true
  })
}

function rankCandidatesByPlan(candidates, plan, targetItemCount) {
  const limit = Number.isInteger(targetItemCount) && targetItemCount > 0
    ? targetItemCount
    : candidates.length
  const dedupedCandidates = dedupeCandidates(candidates)
  const sourceOrder = Array.isArray(plan?.sourcePlans)
    ? [...new Set(plan.sourcePlans.map((sourcePlan) => sourcePlan?.sourceKey).filter(Boolean))]
    : []

  if (sourceOrder.length === 0 || dedupedCandidates.length <= limit) {
    return dedupedCandidates.slice(0, limit)
  }

  const bucketsBySourceKey = new Map(sourceOrder.map((sourceKey) => [sourceKey, []]))
  const overflow = []

  for (const candidate of dedupedCandidates) {
    const bucket = bucketsBySourceKey.get(candidate.sourceKey)

    if (bucket) {
      bucket.push(candidate)
      continue
    }

    overflow.push(candidate)
  }

  const selected = []
  const seenCandidateIds = new Set()

  function appendCandidate(candidate) {
    if (!candidate || seenCandidateIds.has(candidate.candidateId)) {
      return
    }

    selected.push(candidate)
    seenCandidateIds.add(candidate.candidateId)
  }

  let cursor = 0

  while (selected.length < limit) {
    let addedInRound = false

    for (const sourceKey of sourceOrder) {
      const bucket = bucketsBySourceKey.get(sourceKey) ?? []
      const candidate = bucket[cursor]

      if (!candidate) {
        continue
      }

      appendCandidate(candidate)
      addedInRound = true

      if (selected.length >= limit) {
        break
      }
    }

    if (!addedInRound) {
      break
    }

    cursor += 1
  }

  for (const candidate of [...dedupedCandidates, ...overflow]) {
    if (selected.length >= limit) {
      break
    }

    appendCandidate(candidate)
  }

  return selected
}

function mergeItemIndex(items) {
  return items.map((item) => ({
    itemId: item.itemId,
    source: item.source,
    sourceKey: item.sourceKey,
    title: item.title,
    url: item.url,
    detailStatus: item.detailStatus,
  }))
}

function collectCommandIds(items, field) {
  const commandIds = new Set()

  for (const item of items) {
    const value = item?.[field]

    if (Array.isArray(value)) {
      for (const entry of value) {
        if (entry) {
          commandIds.add(entry)
        }
      }
      continue
    }

    if (value) {
      commandIds.add(value)
    }
  }

  return commandIds
}

function filterCommandRunsByIds(commandRuns, commandIds) {
  return commandRuns.filter((commandRun) => commandIds.has(commandRun.commandId))
}

function removeRejectedEntriesForAcceptedItem(rejectedItems, acceptedItem) {
  const acceptedUrl = acceptedItem?.url ?? null
  const acceptedItemId = acceptedItem?.itemId ?? null

  for (let index = rejectedItems.length - 1; index >= 0; index -= 1) {
    const rejectedItem = rejectedItems[index]
    const matchesUrl = acceptedUrl && rejectedItem?.url === acceptedUrl
    const matchesItemId = !acceptedUrl && acceptedItemId && rejectedItem?.itemId === acceptedItemId

    if (matchesUrl || matchesItemId) {
      rejectedItems.splice(index, 1)
    }
  }
}

function createErrorEntry({ command, code, message }) {
  return {
    code,
    message,
    phase: command?.phase ?? null,
    sourceKey: command?.sourceKey ?? null,
    commandId: command?.commandId ?? null,
    createdAt: new Date().toISOString(),
  }
}

function calculateDurationMs(startedAt, finishedAt) {
  if (!startedAt || !finishedAt) {
    return null
  }

  const durationMs = Date.parse(finishedAt) - Date.parse(startedAt)

  return Number.isNaN(durationMs) ? null : Math.max(durationMs, 0)
}

function createNodeHistoryEntry({
  node,
  attempt = null,
  status = 'running',
  startedAt = null,
  finishedAt = null,
  summary = null,
  errorCode = null,
  errorMessage = null,
} = {}) {
  return {
    node,
    attempt,
    status,
    startedAt,
    finishedAt,
    durationMs: calculateDurationMs(startedAt, finishedAt),
    summary,
    errorCode,
    errorMessage,
  }
}

function createTraceEvent({
  taskId,
  node,
  attempt = null,
  status,
  startedAt = null,
  finishedAt = null,
  durationMs = null,
  decision = null,
  summary = null,
  errorCode = null,
  errorMessage = null,
} = {}) {
  return {
    eventId: `evt_${crypto.randomUUID().slice(0, 8)}`,
    taskId,
    node,
    attempt,
    status,
    startedAt,
    finishedAt,
    durationMs,
    decision,
    summary,
    errorCode,
    errorMessage,
  }
}

function completeNodeHistory(taskRecord, { node, attempt = null, status, finishedAt, summary, errorCode, errorMessage }) {
  const nextNodeHistory = [...taskRecord.nodeHistory]

  for (let index = nextNodeHistory.length - 1; index >= 0; index -= 1) {
    const entry = nextNodeHistory[index]

    const matchesAttempt = attempt === null ? !entry.finishedAt : entry.attempt === attempt

    if (entry.node === node && matchesAttempt && !entry.finishedAt) {
      nextNodeHistory[index] = {
        ...entry,
        status,
        finishedAt,
        durationMs: calculateDurationMs(entry.startedAt, finishedAt),
        summary: summary ?? entry.summary ?? null,
        errorCode: errorCode ?? entry.errorCode ?? null,
        errorMessage: errorMessage ?? entry.errorMessage ?? null,
      }
      taskRecord.nodeHistory = nextNodeHistory
      return taskRecord
    }
  }

  nextNodeHistory.push(
    createNodeHistoryEntry({
      node,
      attempt,
      status,
      finishedAt,
      summary,
      errorCode,
      errorMessage,
    })
  )
  taskRecord.nodeHistory = nextNodeHistory
  return taskRecord
}

function logWorkflowInfo() {}

function logWorkflowError() {}

function truncateText(value, maxLength = 280) {
  if (typeof value !== 'string') {
    return null
  }

  const normalized = value.trim()

  if (!normalized) {
    return ''
  }

  if (normalized.length <= maxLength) {
    return normalized
  }

  return `${normalized.slice(0, maxLength)}...`
}

function quoteLogValue(value, maxLength = 120) {
  const text = truncateText(value, maxLength)

  if (text === null || text === '') {
    return null
  }

  return `"${text.replaceAll('"', '\\"')}"`
}

function formatScalar(value) {
  if (value === null || value === undefined || value === '') {
    return null
  }

  return String(value)
}

function formatKeyValue(key, value) {
  const formattedValue = formatScalar(value)

  return formattedValue === null ? null : `${key}=${formattedValue}`
}

function formatQuotedKeyValue(key, value) {
  const formattedValue = quoteLogValue(value)

  return formattedValue === null ? null : `${key}=${formattedValue}`
}

function compactParts(parts) {
  return parts.filter((part) => part !== null && part !== undefined && part !== '').join(' ')
}

function formatAgentLabel(agent, attempt) {
  return attempt === null || attempt === undefined ? agent : `${agent}#${attempt}`
}

function countArray(value) {
  return Array.isArray(value) ? value.length : 0
}

function formatTextList(values) {
  if (!Array.isArray(values) || values.length === 0) {
    return null
  }

  return values
    .map((value) => truncateText(value, 120))
    .filter((value) => value !== null && value !== '')
    .slice(0, 3)
    .join('; ')
}

function formatRetryTargets(retryTargets) {
  if (!Array.isArray(retryTargets) || retryTargets.length === 0) {
    return null
  }

  return retryTargets
    .map((retryTarget) => {
      const target = [retryTarget?.type, retryTarget?.aspectId].filter(Boolean).join(':')
      const reason = truncateText(retryTarget?.reason, 80)
      const advice = formatTextList(retryTarget?.advice)

      return compactParts([
        target || null,
        reason ? `reason=${quoteLogValue(reason, 80)}` : null,
        advice ? `advice=${quoteLogValue(advice, 120)}` : null,
      ])
    })
    .filter(Boolean)
    .slice(0, 3)
    .join('; ')
}

function buildAdviceLines(agentLabel, summary) {
  const adviceFields = [
    ['problems', summary?.problems],
    ['blockingProblems', summary?.blockingProblems],
    ['warnings', summary?.warnings],
    ['keywordAdvice', summary?.keywordAdvice],
    ['sourceAdvice', summary?.sourceAdvice],
    ['retryTargets', formatRetryTargets(summary?.retryTargets)],
    ['missingAspects', summary?.missingAspects],
    ['sourceGaps', summary?.sourceGaps],
    ['retryKeywords', summary?.retryKeywords],
    ['retrySourceAdvice', summary?.retrySourceAdvice],
  ]

  return adviceFields
    .map(([label, value]) => {
      const formattedValue = Array.isArray(value) ? formatTextList(value) : value

      return formattedValue ? `agent ${agentLabel} ${label}: ${formattedValue}` : null
    })
    .filter(Boolean)
}

function buildPlannerCompletedLine(agentLabel, entry) {
  const summary = entry.summary ?? {}

  return compactParts([
    `agent ${agentLabel} completed`,
    formatKeyValue('task', entry.taskId),
    formatKeyValue('request', entry.requestId),
    formatKeyValue('status', entry.status),
    formatQuotedKeyValue('focus', summary.focusTopic),
    formatKeyValue('keywords', countArray(summary.keywords)),
    formatKeyValue('sources', countArray(summary.sourceKeys)),
  ])
}

function buildEvaluatorCompletedLines(agentLabel, entry) {
  const summary = entry.summary ?? {}
  const lines = [
    compactParts([
      `agent ${agentLabel} completed`,
      formatKeyValue('task', entry.taskId),
      formatKeyValue('request', entry.requestId),
      formatKeyValue('status', entry.status),
      formatKeyValue('decision', summary.decision),
      formatKeyValue('score', summary.score),
      formatQuotedKeyValue('retry', summary.retryReason),
      formatKeyValue('next', summary.nextAction),
      formatKeyValue('retryCount', summary.retryCount),
    ]),
  ]

  lines.push(...buildAdviceLines(agentLabel, summary))
  return lines
}

function buildResultValidatorCompletedLines(agentLabel, entry) {
  const summary = entry.summary ?? {}
  const lines = [
    compactParts([
      `agent ${agentLabel} completed`,
      formatKeyValue('task', entry.taskId),
      formatKeyValue('request', entry.requestId),
      formatKeyValue('status', entry.status),
      formatKeyValue('decision', summary.decision),
      formatKeyValue('satisfaction', summary.satisfactionScore),
      formatKeyValue('coverage', summary.coverageScore),
      formatQuotedKeyValue('retry', summary.retryReason),
      formatKeyValue('next', summary.nextAction),
      formatKeyValue('retryCount', summary.retryCount),
    ]),
  ]

  lines.push(...buildAdviceLines(agentLabel, summary))
  return lines
}

function buildAgentDispatchLines(event, entry) {
  const agentLabel = formatAgentLabel(entry.agent, entry.attempt)

  if (event === 'started') {
    return [
      compactParts([
        `agent ${agentLabel} started`,
        formatKeyValue('task', entry.taskId),
        formatKeyValue('request', entry.requestId),
      ]),
    ]
  }

  if (event === 'failed') {
    return [
      compactParts([
        `agent ${agentLabel} failed`,
        formatKeyValue('task', entry.taskId),
        formatKeyValue('request', entry.requestId),
        formatKeyValue('status', entry.status),
        formatKeyValue('code', entry.code),
        formatQuotedKeyValue('detail', entry.detail),
      ]),
    ]
  }

  if (entry.agent === 'planner') {
    return [buildPlannerCompletedLine(agentLabel, entry)]
  }

  if (entry.agent === 'evaluator') {
    return buildEvaluatorCompletedLines(agentLabel, entry)
  }

  if (entry.agent === 'resultValidator') {
    return buildResultValidatorCompletedLines(agentLabel, entry)
  }

  return [
    compactParts([
      `agent ${agentLabel} completed`,
      formatKeyValue('task', entry.taskId),
      formatKeyValue('request', entry.requestId),
      formatKeyValue('status', entry.status),
    ]),
  ]
}

function logAgentDispatch(event, entry) {
  const logger = event === 'failed' ? console.error : console.log

  for (const line of buildAgentDispatchLines(event, entry)) {
    logger(line)
  }
}

function summarizePlan(plan) {
  return {
    focusTopic: plan?.focusTopic ?? null,
    keywords: Array.isArray(plan?.keywords) ? plan.keywords : [],
    sourceKeys: Array.isArray(plan?.sourcePlans)
      ? plan.sourcePlans.map((sourcePlan) => sourcePlan.sourceKey)
      : [],
  }
}

function summarizeEvaluation(evaluation, nextAction, retryCount) {
  return {
    isMatch: evaluation?.isMatch ?? false,
    decision: evaluation?.decision ?? (evaluation?.isMatch ? 'accept' : 'reject'),
    score: evaluation?.score ?? null,
    problems: Array.isArray(evaluation?.problems) ? evaluation.problems : [],
    blockingProblems: Array.isArray(evaluation?.blockingProblems)
      ? evaluation.blockingProblems
      : [],
    warnings: Array.isArray(evaluation?.warnings) ? evaluation.warnings : [],
    keywordAdvice: Array.isArray(evaluation?.keywordAdvice) ? evaluation.keywordAdvice : [],
    sourceAdvice: Array.isArray(evaluation?.sourceAdvice) ? evaluation.sourceAdvice : [],
    retryTargets: Array.isArray(evaluation?.retryTargets) ? evaluation.retryTargets : [],
    retryReason: evaluation?.retryReason ?? '',
    forcedProceed: evaluation?.forcedProceed ?? false,
    forcedProceedReason: evaluation?.forcedProceedReason ?? null,
    retryCount,
    nextAction,
  }
}

function hasExecutableSourcePlans(plan) {
  return Array.isArray(plan?.sourcePlans) && plan.sourcePlans.some((sourcePlan) => sourcePlan?.sourceKey)
}

function isUsablePlanEvaluation(evaluation) {
  return Number.isFinite(evaluation?.score) && evaluation.score >= MIN_USABLE_PLAN_EVALUATION_SCORE
}

function shouldProceedAfterPlanEvaluation({ evaluation, retryCount, maxRetryCount, plan }) {
  if (evaluation?.decision === 'accept' || evaluation?.isMatch) {
    return true
  }

  if (retryCount > maxRetryCount && hasExecutableSourcePlans(plan)) {
    return true
  }

  return retryCount > maxRetryCount && isUsablePlanEvaluation(evaluation) && hasExecutableSourcePlans(plan)
}

function shouldForceProceedAfterPlanEvaluation({ evaluation, retryCount, maxRetryCount, plan }) {
  return (
    !evaluation?.isMatch &&
    !isUsablePlanEvaluation(evaluation) &&
    retryCount > maxRetryCount &&
    hasExecutableSourcePlans(plan)
  )
}

function summarizeResultValidation(validation, nextAction, retryCount) {
  return {
    isSatisfied: validation?.isSatisfied ?? false,
    satisfactionScore: validation?.satisfactionScore ?? null,
    coverageScore: validation?.coverageScore ?? null,
    missingAspects: Array.isArray(validation?.missingAspects) ? validation.missingAspects : [],
    sourceGaps: Array.isArray(validation?.sourceGaps) ? validation.sourceGaps : [],
    retryKeywords: Array.isArray(validation?.retryKeywords) ? validation.retryKeywords : [],
    retrySourceAdvice: Array.isArray(validation?.retrySourceAdvice)
      ? validation.retrySourceAdvice
      : [],
    retryReason: validation?.retryReason ?? '',
    decision: validation?.decision ?? 'fail',
    validatorStage: validation?.validatorStage ?? null,
    retryCount,
    nextAction,
  }
}

function hasAcceptedWorkflowItems(state) {
  return Array.isArray(state?.items) && state.items.length > 0
}

function buildResultValidationError(validation) {
  return createErrorEntry({
    code: 'RESULT_VALIDATION_FAILED',
    message:
      validation?.retryReason ||
      formatTextList(validation?.missingAspects) ||
      'Result validation requested retry after retry budget was exhausted',
  })
}

function summarizeCommands(commands) {
  return {
    commandCount: commands.length,
    commands: commands.map((command) => ({
      commandId: command.commandId,
      phase: command.phase,
      sourceKey: command.sourceKey,
      keyword: command.keyword ?? null,
      targetRef: command.targetRef ?? null,
      status: command.status ?? null,
    })),
  }
}

function summarizeCommand(command) {
  return {
    commandId: command.commandId,
    phase: command.phase,
    source: command.source ?? null,
    sourceKey: command.sourceKey,
    keyword: command.keyword ?? null,
    targetRef: command.targetRef ?? null,
    status: command.status ?? null,
    argv: Array.isArray(command.argv) ? command.argv : [],
  }
}

function summarizeCommandRun(commandRun) {
  return {
    commandId: commandRun.commandId,
    phase: commandRun.phase,
    source: commandRun.source ?? null,
    sourceKey: commandRun.sourceKey,
    keyword: commandRun.keyword ?? null,
    targetRef: commandRun.targetRef ?? null,
    status: commandRun.status,
    exitCode: commandRun.exitCode,
    durationMs: commandRun.durationMs ?? null,
    stdoutPreview: truncateText(commandRun.stdout),
    stderrPreview: truncateText(commandRun.stderr),
  }
}

function summarizeCandidates(candidates) {
  return {
    candidateCount: candidates.length,
    candidates: candidates.slice(0, 10).map((candidate) => ({
      sourceKey: candidate.sourceKey,
      title: candidate.title,
      url: candidate.url,
      rank: candidate.rank ?? null,
    })),
  }
}

function summarizeItems(items, finalStatus) {
  return {
    itemCount: items.length,
    finalStatus,
    items: items.map((item) => ({
      itemId: item.itemId,
      sourceKey: item.sourceKey,
      title: item.title,
      url: item.url,
      detailStatus: item.detailStatus,
    })),
  }
}

function summarizeWiki(manifest) {
  return {
    pageCount: manifest?.pageCount ?? 0,
    indexUrl: manifest?.entryPage?.publicUrl ?? null,
    overviewUrl: manifest?.overviewPage?.publicUrl ?? null,
  }
}

async function runWithConcurrency(items, limit, worker, onResult = null) {
  const results = new Array(items.length)
  let cursor = 0

  async function next() {
    const index = cursor

    if (index >= items.length) {
      return
    }

    cursor += 1
    const result = await worker(items[index], index)
    results[index] = result

    if (typeof onResult === 'function') {
      await onResult(result, items[index], index)
    }

    await next()
  }

  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, () => next()))
  return results
}

export function createWorkflowRunner({
  taskStore,
  taskEvents = null,
  sourceCatalog = createSourceCatalog(),
  debugLogs = false,
  planner = createPlannerAgent({ sourceCatalog }),
  evaluator = createEvaluatorAgent({ sourceCatalog, debugLogs }),
  resultValidator = createResultValidatorAgent({ sourceCatalog }),
  commandExecutor = createCommandExecutor(),
  wikiCompiler = createWikiCompiler(),
  itemQualityGate = evaluateItemQuality,
  buildEvidencePackage = buildResultEvidencePackage,
  wikiCompileMaxItems = DEFAULT_WIKI_COMPILE_MAX_ITEMS,
  targetItemCount = 100,
  discoveryConcurrency = 3,
  detailConcurrency = 2,
} = {}) {
  function logWorkflowDebugInfo(entry) {
    if (debugLogs) {
      logWorkflowInfo(entry)
    }
  }

  function logWorkflowDebugError(entry) {
    if (debugLogs) {
      logWorkflowError(entry)
    }
  }

  async function publishTaskEvent(taskId, type, payload) {
    if (typeof taskEvents?.publish !== 'function') {
      return
    }

    try {
      await taskEvents.publish(taskId, type, payload)
    } catch (error) {
      logWorkflowDebugError({
        message: 'workflow_event_publish_failed',
        taskId,
        type,
        detail: error?.message ?? 'Task event publish failed',
      })
    }
  }

  function logAgentDispatchStarted(entry) {
    logAgentDispatch('started', entry)
  }

  function logAgentDispatchCompleted(entry) {
    logAgentDispatch('completed', entry)
  }

  function logAgentDispatchFailed(entry) {
    logAgentDispatch('failed', entry)
  }

  async function markNodeStarted(taskId, { node, attempt = null, phase, status }) {
    const startedAt = new Date().toISOString()

    await taskStore.updateTask(taskId, (taskRecord) => {
      taskRecord.startedAt = taskRecord.startedAt ?? startedAt
      taskRecord.status = status ?? taskRecord.status
      taskRecord.progress = {
        ...taskRecord.progress,
        phase,
      }
      taskRecord.activeNode = node
      taskRecord.lastEventAt = startedAt
      taskRecord.nodeHistory.push(
        createNodeHistoryEntry({
          node,
          attempt,
          status: 'running',
          startedAt,
        })
      )
      taskRecord.traceEvents.push(
        createTraceEvent({
          taskId,
          node,
          attempt,
          status: 'started',
          startedAt,
        })
      )
      return taskRecord
    })

    await publishTaskEvent(taskId, 'node.started', {
      node,
      attempt,
      phase,
      status,
      startedAt,
    })
    await publishTaskEvent(taskId, 'progress.updated', {
      phase,
      status,
      activeNode: node,
    })

    return startedAt
  }

  async function markNodeFinished(
    taskId,
    { node, attempt = null, status, phase, taskStatus, summary = null, errorCode = null, errorMessage = null, mutate }
  ) {
    const finishedAt = new Date().toISOString()
    let startedAt = null
    let durationMs = null

    await taskStore.updateTask(taskId, (taskRecord) => {
      if (typeof mutate === 'function') {
        mutate(taskRecord, finishedAt)
      }

      taskRecord.status = taskStatus ?? taskRecord.status
      taskRecord.progress = {
        ...taskRecord.progress,
        phase,
      }
      taskRecord.activeNode = null
      taskRecord.lastEventAt = finishedAt
      const startedEntry = [...taskRecord.nodeHistory]
        .reverse()
        .find((entry) => entry.node === node && entry.attempt === attempt && !entry.finishedAt)
      startedAt = startedEntry?.startedAt ?? null
      durationMs = calculateDurationMs(startedAt, finishedAt)
      taskRecord.traceEvents.push(
        createTraceEvent({
          taskId,
          node,
          attempt,
          status,
          startedAt,
          finishedAt,
          durationMs,
          decision: summary?.decision ?? null,
          summary,
          errorCode,
          errorMessage,
        })
      )
      return completeNodeHistory(taskRecord, {
        node,
        attempt,
        status,
        finishedAt,
        summary,
        errorCode,
        errorMessage,
      })
    })

    await publishTaskEvent(taskId, 'node.completed', {
      node,
      attempt,
      status,
      phase,
      taskStatus: taskStatus ?? null,
      startedAt,
      finishedAt,
      durationMs,
      summary,
      errorCode,
      errorMessage,
    })
    await publishTaskEvent(taskId, 'progress.updated', {
      phase,
      status: taskStatus ?? status,
      activeNode: null,
    })

    return finishedAt
  }

  async function syncRunArtifacts(taskId) {
    if (typeof taskStore.writeRunArtifact !== 'function') {
      return
    }

    const taskRecord = await taskStore.getTask(taskId)

    if (!taskRecord) {
      return
    }

    const latestPlan = taskRecord.plannerAttempts.at(-1) ?? null
    const latestPlanEval = taskRecord.evaluationAttempts.at(-1) ?? null
    await taskStore.writeRunArtifact(taskId, 'input', {
      taskId: taskRecord.taskId,
      requestId: taskRecord.requestId,
      query: taskRecord.query,
      createdAt: taskRecord.createdAt,
    })

    if (latestPlan) {
      await taskStore.writeRunArtifact(taskId, 'plan', latestPlan)
    }

    if (latestPlanEval) {
      await taskStore.writeRunArtifact(taskId, 'plan-eval', latestPlanEval)
    }

    await taskStore.writeRunArtifact(taskId, 'trace', taskRecord.traceEvents ?? [])
    await taskStore.writeRunArtifact(taskId, 'score', buildRunScore(taskRecord))
    await taskStore.writeRunArtifact(taskId, 'report', renderRunReport(taskRecord), 'text')
  }

  async function plannerNode(state) {
    const attempt = state.plannerAttempts.length + 1
    logWorkflowDebugInfo({
      message: 'workflow_node_started',
      taskId: state.taskId,
      requestId: state.requestId,
      node: 'planner',
      attempt,
    })
    logAgentDispatchStarted({
      agent: 'planner',
      taskId: state.taskId,
      requestId: state.requestId,
      attempt,
    })
    await markNodeStarted(state.taskId, {
      node: 'planner',
      attempt,
      phase: 'planning',
      status: 'planning',
    })
    let plan

    try {
      plan = await planner.plan({
        query: state.query,
        feedback: state.feedback,
        previousPlan: state.activePlan,
        attempt,
      })
    } catch (error) {
      logAgentDispatchFailed({
        agent: 'planner',
        taskId: state.taskId,
        requestId: state.requestId,
        attempt,
        status: error?.code?.endsWith('_TIMEOUT') ? 'timed_out' : 'failed',
        code: error?.code ?? 'PLANNER_FAILED',
        detail: error?.message ?? 'Planner failed',
      })
      throw error
    }

    const nextPlannerAttempts = [...state.plannerAttempts, { attempt, ...plan }]
    const planSummary = summarizePlan(plan)

    await markNodeFinished(state.taskId, {
      node: 'planner',
      attempt,
      status: 'completed',
      phase: 'planning',
      taskStatus: 'planning',
      summary: planSummary,
      mutate(taskRecord) {
        taskRecord.retryCount = state.retryCount
        taskRecord.plannerAttempts = nextPlannerAttempts
        taskRecord.activePlan = plan
      },
    })

    logWorkflowDebugInfo({
      message: 'workflow_node_completed',
      taskId: state.taskId,
      requestId: state.requestId,
      node: 'planner',
      attempt,
      output: planSummary,
    })

    logAgentDispatchCompleted({
      agent: 'planner',
      taskId: state.taskId,
      requestId: state.requestId,
      attempt,
      status: 'completed',
      summary: planSummary,
    })

    return {
      activePlan: plan,
      plannerAttempts: nextPlannerAttempts,
    }
  }

  async function evaluatorNode(state) {
    const attempt = state.evaluationAttempts.length + 1
    logWorkflowDebugInfo({
      message: 'workflow_node_started',
      taskId: state.taskId,
      requestId: state.requestId,
      node: 'evaluator',
      attempt,
    })
    logAgentDispatchStarted({
      agent: 'evaluator',
      taskId: state.taskId,
      requestId: state.requestId,
      attempt,
    })
    await markNodeStarted(state.taskId, {
      node: 'evaluator',
      attempt,
      phase: 'evaluating',
      status: 'evaluating',
    })

    try {
      const evaluation = await evaluator.evaluate({
        query: state.query,
        plan: state.activePlan,
        attempt,
        taskId: state.taskId,
        requestId: state.requestId,
      })
      const nextRetryCount =
        evaluation.decision === 'accept' || evaluation.isMatch ? state.retryCount : state.retryCount + 1
      const forcedProceed = shouldForceProceedAfterPlanEvaluation({
        evaluation,
        retryCount: nextRetryCount,
        maxRetryCount: state.maxRetryCount,
        plan: state.activePlan,
      })
      const normalizedEvaluation = forcedProceed
        ? {
            ...evaluation,
            forcedProceed: true,
            forcedProceedReason: 'planning_retry_budget_exhausted',
          }
        : evaluation
      const nextEvaluationAttempts = [
        ...state.evaluationAttempts,
        { attempt, ...normalizedEvaluation },
      ]
      const shouldProceed = shouldProceedAfterPlanEvaluation({
        evaluation: normalizedEvaluation,
        retryCount: nextRetryCount,
        maxRetryCount: state.maxRetryCount,
        plan: state.activePlan,
      })
      const shouldProceedWithWarning = !evaluation.isMatch && shouldProceed
      const nextErrors = shouldProceedWithWarning
        ? [
            ...state.errors,
            createErrorEntry({
              code: forcedProceed ? 'PLAN_EVALUATION_FORCED_PROCEED' : 'PLAN_EVALUATION_DEGRADED',
              message:
                evaluation.retryReason ||
                `Plan evaluation score ${evaluation.score} met usable threshold ${MIN_USABLE_PLAN_EVALUATION_SCORE}`,
            }),
          ]
        : state.errors
      const nextAction = shouldProceed
        ? 'buildDiscoveryCommands'
        : nextRetryCount <= state.maxRetryCount
          ? 'planner'
          : 'failTask'
      const evaluationSummary = {
        ...summarizeEvaluation(normalizedEvaluation, nextAction, nextRetryCount),
        degraded: shouldProceedWithWarning,
      }

      await markNodeFinished(state.taskId, {
        node: 'evaluator',
        attempt,
        status: 'completed',
        phase: 'evaluating',
        taskStatus: 'evaluating',
        summary: evaluationSummary,
        mutate(taskRecord) {
          taskRecord.retryCount = nextRetryCount
          taskRecord.evaluationAttempts = nextEvaluationAttempts
          taskRecord.errors = nextErrors
        },
      })

      logWorkflowDebugInfo({
        message: 'workflow_node_completed',
        taskId: state.taskId,
        requestId: state.requestId,
        node: 'evaluator',
        attempt,
        output: evaluationSummary,
      })

      logAgentDispatchCompleted({
        agent: 'evaluator',
        taskId: state.taskId,
        requestId: state.requestId,
        attempt,
        status: 'completed',
        summary: evaluationSummary,
      })

      return {
        evaluationAttempts: nextEvaluationAttempts,
        errors: nextErrors,
        feedback: shouldProceed ? null : normalizedEvaluation,
        retryCount: nextRetryCount,
        continueWithoutEvaluation: false,
      }
    } catch (error) {
      if (error?.code !== 'EVALUATOR_TIMEOUT') {
        logAgentDispatchFailed({
          agent: 'evaluator',
          taskId: state.taskId,
          requestId: state.requestId,
          attempt,
          status: 'failed',
          code: error?.code ?? 'EVALUATOR_FAILED',
          detail: error?.message ?? 'Evaluator failed',
        })
        throw error
      }

      const timeoutAttempt = {
        attempt,
        isMatch: null,
        score: null,
        problems: [],
        keywordAdvice: [],
        sourceAdvice: [],
        retryReason: '',
        timedOut: true,
        errorCode: error.code,
        errorMessage: error.message,
      }
      const errors = [
        ...state.errors,
        createErrorEntry({
          code: error.code,
          message: error.message,
        }),
      ]

      await markNodeFinished(state.taskId, {
        node: 'evaluator',
        attempt,
        status: 'timed_out',
        phase: 'evaluating',
        taskStatus: 'evaluating',
        summary: {
          timedOut: true,
        },
        errorCode: error.code,
        errorMessage: error.message,
        mutate(taskRecord) {
          taskRecord.evaluationAttempts = [...taskRecord.evaluationAttempts, timeoutAttempt]
          taskRecord.errors = errors
        },
      })

      logWorkflowDebugError({
        message: 'workflow_node_completed',
        taskId: state.taskId,
        requestId: state.requestId,
        node: 'evaluator',
        attempt,
        output: {
          timedOut: true,
          code: error.code,
        },
      })

      logAgentDispatchFailed({
        agent: 'evaluator',
        taskId: state.taskId,
        requestId: state.requestId,
        attempt,
        status: 'timed_out',
        code: error.code,
        detail: error.message,
      })

      return {
        evaluationAttempts: [...state.evaluationAttempts, timeoutAttempt],
        errors,
        feedback: null,
        continueWithoutEvaluation: true,
      }
    }
  }

  async function buildDiscoveryCommandsNode(state) {
    logWorkflowDebugInfo({
      message: 'workflow_node_started',
      taskId: state.taskId,
      requestId: state.requestId,
      node: 'buildDiscoveryCommands',
    })
    await markNodeStarted(state.taskId, {
      node: 'buildDiscoveryCommands',
      phase: 'discovering',
      status: 'discovering',
    })
    const commands = sourceCatalog.buildDiscoveryCommands(state.activePlan).map((command) => ({
      ...command,
      commandId: createCommandId('discovery'),
      phase: 'discovery',
      status: 'queued',
      attempt: 1,
    }))

    await markNodeFinished(state.taskId, {
      node: 'buildDiscoveryCommands',
      status: 'completed',
      phase: 'discovering',
      taskStatus: 'discovering',
      summary: summarizeCommands(commands),
      mutate(taskRecord) {
        taskRecord.discoveryCommands = commands
        taskRecord.progress = {
          ...taskRecord.progress,
          discoveryTotal: commands.length,
          discoveryDone: 0,
        }
      },
    })

    logWorkflowDebugInfo({
      message: 'workflow_node_completed',
      taskId: state.taskId,
      requestId: state.requestId,
      node: 'buildDiscoveryCommands',
      output: summarizeCommands(commands),
    })

    return {
      discoveryCommands: commands,
    }
  }

  async function runDiscoveryNode(state) {
    logWorkflowDebugInfo({
      message: 'workflow_node_started',
      taskId: state.taskId,
      requestId: state.requestId,
      node: 'runDiscovery',
      commandCount: state.discoveryCommands.length,
    })
    await markNodeStarted(state.taskId, {
      node: 'runDiscovery',
      phase: 'discovering',
      status: 'discovering',
    })
    const errors = [...state.errors]
    const commandRuns = await runWithConcurrency(
      state.discoveryCommands,
      discoveryConcurrency,
      async (command) => {
        await publishTaskEvent(state.taskId, 'command.started', summarizeCommand(command))
        const result = await commandExecutor.execute(command)
        const commandRun = {
          ...command,
          ...result,
          status: result.exitCode === 0 ? 'succeeded' : 'failed',
        }
        const commandSummary = summarizeCommandRun(commandRun)

        logWorkflowDebugInfo({
          message: 'workflow_command_completed',
          taskId: state.taskId,
          requestId: state.requestId,
          ...commandSummary,
        })
        await publishTaskEvent(state.taskId, 'command.completed', commandSummary)
        return commandRun
      }
    )
    const nextCandidates = []

    for (const commandRun of commandRuns) {
      if (commandRun.status === 'succeeded') {
        try {
          nextCandidates.push(...sourceCatalog.parseDiscoveryOutput(commandRun))
        } catch (error) {
          errors.push(
            createErrorEntry({
              command: commandRun,
              code: 'DISCOVERY_PARSE_FAILED',
              message: error.message,
            })
          )
        }
      } else {
        errors.push(
          createErrorEntry({
            command: commandRun,
            code: 'DISCOVERY_COMMAND_FAILED',
            message: commandRun.stderr || `Command exited with ${commandRun.exitCode}`,
          })
        )
      }
    }

    const discoveryCandidates = rankCandidatesByPlan(nextCandidates, state.activePlan, targetItemCount)

    await markNodeFinished(state.taskId, {
      node: 'runDiscovery',
      status: 'completed',
      phase: 'discovering',
      taskStatus: 'discovering',
      summary: {
        ...summarizeCandidates(discoveryCandidates),
        errorCount: errors.length,
      },
      mutate(taskRecord) {
        taskRecord.discoveryCommands = commandRuns
        taskRecord.errors = errors
        taskRecord.progress = {
          ...taskRecord.progress,
          discoveryDone: commandRuns.length,
        }
      },
    })

    logWorkflowDebugInfo({
      message: 'workflow_node_completed',
      taskId: state.taskId,
      requestId: state.requestId,
      node: 'runDiscovery',
      output: {
        ...summarizeCandidates(discoveryCandidates),
        errorCount: errors.length,
      },
    })

    return {
      discoveryCandidates,
      discoveryCommands: commandRuns,
      errors,
    }
  }

  async function buildDetailCommandsNode(state) {
    logWorkflowDebugInfo({
      message: 'workflow_node_started',
      taskId: state.taskId,
      requestId: state.requestId,
      node: 'buildDetailCommands',
      candidateCount: state.discoveryCandidates.length,
    })
    await markNodeStarted(state.taskId, {
      node: 'buildDetailCommands',
      phase: 'hydrating',
      status: 'hydrating',
    })
    const commands = sourceCatalog.buildDetailCommands(state.discoveryCandidates).map((command) => ({
      ...command,
      commandId: createCommandId('detail'),
      phase: 'detail',
      status: 'queued',
      attempt: 1,
    }))

    await markNodeFinished(state.taskId, {
      node: 'buildDetailCommands',
      status: 'completed',
      phase: 'hydrating',
      taskStatus: 'hydrating',
      summary: summarizeCommands(commands),
      mutate(taskRecord) {
        taskRecord.detailCommands = commands
        taskRecord.progress = {
          ...taskRecord.progress,
          detailTotal: commands.length,
          detailDone: 0,
        }
      },
    })

    logWorkflowDebugInfo({
      message: 'workflow_node_completed',
      taskId: state.taskId,
      requestId: state.requestId,
      node: 'buildDetailCommands',
      output: summarizeCommands(commands),
    })

    return {
      detailCommands: commands,
    }
  }

  async function runDetailNode(state) {
    logWorkflowDebugInfo({
      message: 'workflow_node_started',
      taskId: state.taskId,
      requestId: state.requestId,
      node: 'runDetail',
      commandCount: state.detailCommands.length,
    })
    await markNodeStarted(state.taskId, {
      node: 'runDetail',
      phase: 'hydrating',
      status: 'hydrating',
    })
    const errors = [...state.errors]
    const acceptedItems = Array.isArray(state.items) ? [...state.items] : []
    const currentRoundAcceptedItems = []
    const rejectedItems = Array.isArray(state.rejectedItems) ? [...state.rejectedItems] : []
    const seenUrls = new Set(acceptedItems.map((item) => item?.url).filter(Boolean))
    const detailAttempt = state.resultValidationAttempts.length + 1
    const plannerAttempt = state.plannerAttempts.length
    const candidatesById = new Map()
    const expectedDetailCountByCandidateId = new Map()
    const completedDetailRunsByCandidateId = new Map()
    const processedCandidateIds = new Set()
    let detailSideEffectQueue = Promise.resolve()
    let completedDetailRunCount = 0

    for (const candidate of state.discoveryCandidates) {
      if (!candidate?.candidateId) {
        continue
      }

      candidatesById.set(candidate.candidateId, candidate)
      expectedDetailCountByCandidateId.set(candidate.candidateId, 0)
      completedDetailRunsByCandidateId.set(candidate.candidateId, [])
    }

    for (const command of state.detailCommands) {
      if (!command?.candidateId) {
        continue
      }

      expectedDetailCountByCandidateId.set(
        command.candidateId,
        (expectedDetailCountByCandidateId.get(command.candidateId) ?? 0) + 1
      )
    }

    async function updateDetailProgress() {
      await taskStore.updateTask(state.taskId, (taskRecord) => {
        taskRecord.itemIndex = mergeItemIndex(acceptedItems)
        taskRecord.progress = {
          ...taskRecord.progress,
          detailDone: completedDetailRunCount,
          itemCount: acceptedItems.length,
        }
        return taskRecord
      })
    }

    function enqueueDetailSideEffect(runSideEffect) {
      const nextSideEffect = detailSideEffectQueue.then(runSideEffect)
      detailSideEffectQueue = nextSideEffect.catch(() => {})
      return nextSideEffect
    }

    async function processCompletedCandidate(candidateId) {
      if (!candidateId || processedCandidateIds.has(candidateId)) {
        return
      }

      const candidate = candidatesById.get(candidateId)
      const expectedDetailCount = expectedDetailCountByCandidateId.get(candidateId) ?? 0
      const candidateDetailRuns = completedDetailRunsByCandidateId.get(candidateId) ?? []

      if (!candidate || candidateDetailRuns.length < expectedDetailCount) {
        return
      }

      processedCandidateIds.add(candidateId)

      const items = sourceCatalog.normalizeItems({
        taskId: state.taskId,
        candidates: [candidate],
        detailRuns: candidateDetailRuns,
        createItemId,
        errors,
      })

      for (const item of items) {
        const qualityDecision = itemQualityGate({
          query: state.query,
          plan: state.activePlan,
          item,
          seenUrls,
        })

        if (qualityDecision.accepted) {
          removeRejectedEntriesForAcceptedItem(rejectedItems, item)
          acceptedItems.push(item)
          currentRoundAcceptedItems.push(item)

          if (qualityDecision.url) {
            seenUrls.add(qualityDecision.url)
          }

          await taskStore.writeItems(state.taskId, [item])
          await updateDetailProgress()
          await publishTaskEvent(state.taskId, 'item.accepted', {
            itemId: item.itemId ?? null,
            source: item.source ?? null,
            sourceKey: item.sourceKey ?? null,
            title: item.title ?? null,
            url: item.url ?? null,
            contentType: item.contentType ?? null,
            detailStatus: item.detailStatus ?? null,
            score: qualityDecision.score ?? null,
            matchedKeywords: Array.isArray(qualityDecision.matchedKeywords)
              ? qualityDecision.matchedKeywords
              : [],
          })
          continue
        }

        rejectedItems.push({
          itemId: item.itemId ?? qualityDecision.itemId ?? null,
          title: item.title ?? null,
          url: item.url ?? qualityDecision.url ?? null,
          source: item.source ?? null,
          sourceKey: item.sourceKey ?? null,
          contentType: item.contentType ?? null,
          detailStatus: item.detailStatus ?? null,
          reasons: Array.isArray(qualityDecision.reasons) ? qualityDecision.reasons : [],
          score: qualityDecision.score ?? null,
          matchedKeywords: Array.isArray(qualityDecision.matchedKeywords)
            ? qualityDecision.matchedKeywords
            : [],
          contentLength: qualityDecision.contentLength ?? 0,
          discoveryCommandId: item.discoveryCommandId ?? null,
          detailCommandIds: Array.isArray(item.detailCommandIds) ? item.detailCommandIds : [],
          attempt: detailAttempt,
          plannerAttempt,
        })
      }
    }

    const detailRuns = await runWithConcurrency(
      state.detailCommands,
      detailConcurrency,
      async (command) => {
        await publishTaskEvent(state.taskId, 'command.started', summarizeCommand(command))
        const result = await commandExecutor.execute(command)
        const commandRun = {
          ...command,
          ...result,
          status: result.exitCode === 0 ? 'succeeded' : 'failed',
        }
        const commandSummary = summarizeCommandRun(commandRun)

        logWorkflowDebugInfo({
          message: 'workflow_command_completed',
          taskId: state.taskId,
          requestId: state.requestId,
          ...commandSummary,
        })
        await publishTaskEvent(state.taskId, 'command.completed', commandSummary)
        return commandRun
      },
      async (commandRun) => {
        await enqueueDetailSideEffect(async () => {
          completedDetailRunCount += 1

          if (commandRun?.candidateId) {
            const candidateDetailRuns = completedDetailRunsByCandidateId.get(commandRun.candidateId) ?? []
            candidateDetailRuns.push(commandRun)
            completedDetailRunsByCandidateId.set(commandRun.candidateId, candidateDetailRuns)
            await processCompletedCandidate(commandRun.candidateId)
          }

          await updateDetailProgress()
        })
      }
    )

    await detailSideEffectQueue

    for (const [candidateId, expectedDetailCount] of expectedDetailCountByCandidateId.entries()) {
      if (expectedDetailCount === 0) {
        await processCompletedCandidate(candidateId)
      }
    }

    const retainedDiscoveryCommandIds = collectCommandIds(currentRoundAcceptedItems, 'discoveryCommandId')
    const retainedDetailCommandIds = collectCommandIds(currentRoundAcceptedItems, 'detailCommandIds')
    const persistedDiscoveryRuns = filterCommandRunsByIds(state.discoveryCommands, retainedDiscoveryCommandIds)
    const persistedDetailRuns = filterCommandRunsByIds(detailRuns, retainedDetailCommandIds)

    for (const detailRun of detailRuns) {
      if (detailRun.status !== 'succeeded') {
        errors.push(
          createErrorEntry({
            command: detailRun,
            code: 'DETAIL_COMMAND_FAILED',
            message: detailRun.stderr || `Command exited with ${detailRun.exitCode}`,
          })
        )
      }
    }

    await taskStore.writePhaseCommands(state.taskId, 'discovery', persistedDiscoveryRuns)
    await taskStore.writePhaseCommands(state.taskId, 'detail', persistedDetailRuns)

    if (typeof taskStore.writeRejectedItems === 'function') {
      await taskStore.writeRejectedItems(state.taskId, rejectedItems)
    }

    const evidencePackage = buildEvidencePackage({
      query: state.query,
      plan: state.activePlan,
      acceptedItems,
      rejectedItems,
      errors,
    })

    if (typeof taskStore.writeRunArtifact === 'function') {
      await taskStore.writeRunArtifact(state.taskId, 'evidence-package', evidencePackage)
    }

    const finalStatus =
      acceptedItems.length === 0
        ? 'failed'
        : errors.length > 0
          ? 'completed_with_errors'
          : 'completed'

    await markNodeFinished(state.taskId, {
      node: 'runDetail',
      status: acceptedItems.length === 0 ? 'failed' : 'completed',
      phase: acceptedItems.length === 0 ? 'failed' : 'validating_results',
      taskStatus: acceptedItems.length === 0 ? 'failed' : 'validating_results',
      summary: summarizeItems(acceptedItems, finalStatus),
      mutate(taskRecord) {
        taskRecord.detailCommands = detailRuns
        taskRecord.itemIndex = mergeItemIndex(acceptedItems)
        taskRecord.rejectedItemCount = rejectedItems.length
        taskRecord.errors = errors
        taskRecord.progress = {
          ...taskRecord.progress,
          detailDone: detailRuns.length,
          itemCount: acceptedItems.length,
        }
      },
    })

    logWorkflowDebugInfo({
      message: 'workflow_node_completed',
      taskId: state.taskId,
      requestId: state.requestId,
      node: 'runDetail',
      output: summarizeItems(acceptedItems, finalStatus),
    })

    return {
      detailRuns,
      items: acceptedItems,
      rejectedItems,
      evidencePackage,
      itemIndex: mergeItemIndex(acceptedItems),
      errors,
      finalStatus,
    }
  }

  async function resultValidatorNode(state) {
    const attempt = state.resultValidationAttempts.length + 1

    logWorkflowDebugInfo({
      message: 'workflow_node_started',
      taskId: state.taskId,
      requestId: state.requestId,
      node: 'resultValidator',
      attempt,
      itemCount: state.items.length,
    })
    logAgentDispatchStarted({
      agent: 'resultValidator',
      taskId: state.taskId,
      requestId: state.requestId,
      attempt,
    })
    await markNodeStarted(state.taskId, {
      node: 'resultValidator',
      attempt,
      phase: 'validating_results',
      status: 'validating_results',
    })

    let validation

    try {
      validation = await resultValidator.validate({
        query: state.query,
        plan: state.activePlan,
        items: state.items,
        evidencePackage: state.evidencePackage,
        attempt,
        taskId: state.taskId,
        requestId: state.requestId,
      })
    } catch (error) {
      if (error?.code === 'RESULT_VALIDATOR_TIMEOUT' && state.items.length > 0) {
        const timeoutAttempt = {
          attempt,
          isSatisfied: null,
          satisfactionScore: null,
          coverageScore: null,
          missingAspects: [],
          sourceGaps: [],
          retryKeywords: [],
          retrySourceAdvice: [],
          retryReason: error.message,
          decision: 'accept',
          timedOut: true,
          errorCode: error.code,
          errorMessage: error.message,
        }
        const errors = [
          ...state.errors,
          createErrorEntry({
            code: error.code,
            message: error.message,
          }),
        ]
        const nextValidationAttempts = [...state.resultValidationAttempts, timeoutAttempt]
        const validationSummary = {
          ...summarizeResultValidation(timeoutAttempt, 'compileWiki', state.retryCount),
          timedOut: true,
          errorCode: error.code,
        }

        await markNodeFinished(state.taskId, {
          node: 'resultValidator',
          attempt,
          status: 'timed_out',
          phase: 'validating_results',
          taskStatus: 'validating_results',
          summary: validationSummary,
          errorCode: error.code,
          errorMessage: error.message,
          mutate(taskRecord) {
            taskRecord.resultValidationAttempts = nextValidationAttempts
            taskRecord.errors = errors
          },
        })

        logWorkflowDebugError({
          message: 'workflow_node_completed',
          taskId: state.taskId,
          requestId: state.requestId,
          node: 'resultValidator',
          attempt,
          output: validationSummary,
        })

        logAgentDispatchFailed({
          agent: 'resultValidator',
          taskId: state.taskId,
          requestId: state.requestId,
          attempt,
          status: 'timed_out',
          code: error.code,
          detail: error.message,
        })

        return {
          resultValidationAttempts: nextValidationAttempts,
          errors,
          feedback: null,
        }
      }

      logAgentDispatchFailed({
        agent: 'resultValidator',
        taskId: state.taskId,
        requestId: state.requestId,
        attempt,
        status: error?.code?.endsWith('_TIMEOUT') ? 'timed_out' : 'failed',
        code: error?.code ?? 'RESULT_VALIDATOR_FAILED',
        detail: error?.message ?? 'Result validator failed',
      })
      throw error
    }

    const shouldRetry = validation.decision === 'retry'
    const nextRetryCount = shouldRetry ? state.retryCount + 1 : state.retryCount
    const retryBudgetExhausted = shouldRetry && nextRetryCount > state.maxRetryCount
    const shouldCompilePartialWiki = retryBudgetExhausted && hasAcceptedWorkflowItems(state)
    const nextAction =
      validation.decision === 'accept'
        ? 'compileWiki'
        : shouldRetry && nextRetryCount <= state.maxRetryCount
          ? 'planner'
          : shouldCompilePartialWiki
            ? 'compileWiki'
            : 'failTask'
    const nextErrors = shouldCompilePartialWiki
      ? [...state.errors, buildResultValidationError(validation)]
      : state.errors
    const nextValidationAttempts = [
      ...state.resultValidationAttempts,
      {
        attempt,
        ...validation,
      },
    ]
    const validationSummary = summarizeResultValidation(validation, nextAction, nextRetryCount)
    const nextFeedback =
      validation.decision === 'accept'
        ? null
        : {
            ...validation,
            problems: validation.missingAspects,
            keywordAdvice: validation.retryKeywords,
            sourceAdvice: validation.retrySourceAdvice,
          }

    await markNodeFinished(state.taskId, {
      node: 'resultValidator',
      attempt,
      status: 'completed',
      phase: 'validating_results',
      taskStatus: 'validating_results',
      summary: validationSummary,
      mutate(taskRecord) {
        taskRecord.retryCount = nextRetryCount
        taskRecord.resultValidationAttempts = nextValidationAttempts
        taskRecord.errors = nextErrors
      },
    })

    logWorkflowDebugInfo({
      message: 'workflow_node_completed',
      taskId: state.taskId,
      requestId: state.requestId,
      node: 'resultValidator',
      attempt,
      output: validationSummary,
    })

    logAgentDispatchCompleted({
      agent: 'resultValidator',
      taskId: state.taskId,
      requestId: state.requestId,
      attempt,
      status: 'completed',
      summary: validationSummary,
    })

    return {
      resultValidationAttempts: nextValidationAttempts,
      retryCount: nextRetryCount,
      errors: nextErrors,
      feedback: nextFeedback,
    }
  }

  async function compileWikiNode(state) {
    const finalStatus =
      state.finalStatus === 'failed'
        ? 'failed'
        : state.errors.length > 0
          ? 'completed_with_errors'
          : state.finalStatus

    logWorkflowDebugInfo({
      message: 'workflow_node_started',
      taskId: state.taskId,
      requestId: state.requestId,
      node: 'compileWiki',
      itemCount: state.items.length,
    })
    await markNodeStarted(state.taskId, {
      node: 'compileWiki',
      phase: 'compiling_wiki',
      status: 'compiling_wiki',
    })

    if (!Array.isArray(state.items) || state.items.length === 0) {
      const wikiSummary = summarizeWiki(null)

      await markNodeFinished(state.taskId, {
        node: 'compileWiki',
        status: 'completed',
        phase: finalStatus,
        taskStatus: finalStatus,
        summary: wikiSummary,
        mutate(taskRecord, finishedAt) {
          taskRecord.finishedAt = finishedAt
        },
      })
      await publishTaskEvent(state.taskId, 'wiki.completed', wikiSummary)

      logWorkflowDebugInfo({
        message: 'workflow_node_completed',
        taskId: state.taskId,
        requestId: state.requestId,
        node: 'compileWiki',
        output: wikiSummary,
      })

      return {
        finalStatus,
        errors: state.errors,
        itemIndex: state.itemIndex,
      }
    }

    try {
      const wikiSelection = selectWikiItems({
        items: state.items,
        plan: state.activePlan,
        maxItems: wikiCompileMaxItems,
      })
      const wikiArtifacts = await wikiCompiler.compile({
        query: state.query,
        items: wikiSelection.items,
        plan: state.activePlan,
        selectionSummary: wikiSelection,
      })
      const manifest = await taskStore.writeWikiArtifacts(state.taskId, wikiArtifacts)
      const wikiSummary = summarizeWiki(manifest)

      await markNodeFinished(state.taskId, {
        node: 'compileWiki',
        status: 'completed',
        phase: finalStatus,
        taskStatus: finalStatus,
        summary: wikiSummary,
        mutate(taskRecord, finishedAt) {
          taskRecord.finishedAt = finishedAt
        },
      })
      await publishTaskEvent(state.taskId, 'wiki.completed', wikiSummary)

      logWorkflowDebugInfo({
        message: 'workflow_node_completed',
        taskId: state.taskId,
        requestId: state.requestId,
        node: 'compileWiki',
        output: wikiSummary,
      })

      return {
        finalStatus,
        errors: state.errors,
        itemIndex: state.itemIndex,
      }
    } catch (error) {
      const wikiError = createErrorEntry({
        code: 'WIKI_COMPILE_FAILED',
        message: error?.message ?? 'Wiki compilation failed',
      })
      const errors = [...state.errors, wikiError]
      const failedFinalStatus = finalStatus === 'failed' ? 'failed' : 'completed_with_errors'

      await markNodeFinished(state.taskId, {
        node: 'compileWiki',
        status: 'failed',
        phase: failedFinalStatus,
        taskStatus: failedFinalStatus,
        summary: {
          pageCount: 0,
          indexUrl: null,
          errorCode: wikiError.code,
        },
        errorCode: wikiError.code,
        errorMessage: wikiError.message,
        mutate(taskRecord, finishedAt) {
          taskRecord.finishedAt = finishedAt
          taskRecord.errors = errors
        },
      })

      logWorkflowDebugError({
        message: 'workflow_node_completed',
        taskId: state.taskId,
        requestId: state.requestId,
        node: 'compileWiki',
        output: {
          finalStatus: failedFinalStatus,
          errorCode: wikiError.code,
          errorMessage: wikiError.message,
        },
      })

      return {
        finalStatus: failedFinalStatus,
        errors,
        itemIndex: state.itemIndex,
      }
    }
  }

  async function failTaskNode(state) {
    logWorkflowDebugInfo({
      message: 'workflow_node_started',
      taskId: state.taskId,
      requestId: state.requestId,
      node: 'failTask',
    })
    await markNodeStarted(state.taskId, {
      node: 'failTask',
      phase: 'failed',
      status: 'failed',
    })
    const latestEvaluation = state.evaluationAttempts.at(-1)
    const latestValidation = state.resultValidationAttempts.at(-1)
    const retryReason =
      latestValidation?.retryReason ||
      latestEvaluation?.retryReason ||
      'Search plan or crawled results did not pass evaluation'
    const errors = [
      ...state.errors,
      createErrorEntry({
        code: latestValidation ? 'RESULT_VALIDATION_FAILED' : 'PLAN_EVALUATION_FAILED',
        message: retryReason,
      }),
    ]

    await markNodeFinished(state.taskId, {
      node: 'failTask',
      status: 'completed',
      phase: 'failed',
      taskStatus: 'failed',
      summary: {
        finalStatus: 'failed',
        errorCount: errors.length,
        retryReason,
      },
      mutate(taskRecord, finishedAt) {
        taskRecord.finishedAt = finishedAt
        taskRecord.errors = errors
      },
    })

    logWorkflowDebugError({
      message: 'workflow_node_completed',
      taskId: state.taskId,
      requestId: state.requestId,
      node: 'failTask',
      output: {
        finalStatus: 'failed',
        errorCount: errors.length,
        retryReason,
      },
    })

    return {
      errors,
      finalStatus: 'failed',
    }
  }

  function routeAfterEvaluation(state) {
    const latestEvaluation = state.evaluationAttempts.at(-1)

    if (state.continueWithoutEvaluation || latestEvaluation?.timedOut) {
      return 'buildDiscoveryCommands'
    }

    if (
      shouldProceedAfterPlanEvaluation({
        evaluation: latestEvaluation,
        retryCount: state.retryCount,
        maxRetryCount: state.maxRetryCount,
        plan: state.activePlan,
      })
    ) {
      return 'buildDiscoveryCommands'
    }

    if (state.retryCount <= state.maxRetryCount) {
      return 'planner'
    }

    return 'failTask'
  }

  function routeAfterResultValidation(state) {
    const latestValidation = state.resultValidationAttempts.at(-1)

    if (latestValidation?.decision === 'accept') {
      return 'compileWiki'
    }

    if (latestValidation?.decision === 'retry') {
      if (state.retryCount <= state.maxRetryCount) {
        return 'planner'
      }

      if (hasAcceptedWorkflowItems(state)) {
        return 'compileWiki'
      }
    }

    return 'failTask'
  }

  const graph = new StateGraph(workflowStateSchema)
    .addNode('planner', plannerNode)
    .addNode('evaluator', evaluatorNode)
    .addNode('buildDiscoveryCommands', buildDiscoveryCommandsNode)
    .addNode('runDiscovery', runDiscoveryNode)
    .addNode('buildDetailCommands', buildDetailCommandsNode)
    .addNode('runDetail', runDetailNode)
    .addNode('resultValidator', resultValidatorNode)
    .addNode('compileWiki', compileWikiNode)
    .addNode('failTask', failTaskNode)
    .addEdge(START, 'planner')
    .addEdge('planner', 'evaluator')
    .addConditionalEdges('evaluator', routeAfterEvaluation, [
      'planner',
      'buildDiscoveryCommands',
      'failTask',
    ])
    .addEdge('buildDiscoveryCommands', 'runDiscovery')
    .addEdge('runDiscovery', 'buildDetailCommands')
    .addEdge('buildDetailCommands', 'runDetail')
    .addEdge('runDetail', 'resultValidator')
    .addConditionalEdges('resultValidator', routeAfterResultValidation, [
      'planner',
      'compileWiki',
      'failTask',
    ])
    .addEdge('compileWiki', END)
    .addEdge('failTask', END)
    .compile()

  async function runTask(taskId) {
    const taskRecord = await taskStore.getTask(taskId)

    if (!taskRecord) {
      throw new Error(`TASK_NOT_FOUND:${taskId}`)
    }

    logWorkflowDebugInfo({
      message: 'workflow_started',
      taskId: taskRecord.taskId,
      requestId: taskRecord.requestId ?? null,
      query: taskRecord.query,
    })
    await publishTaskEvent(taskRecord.taskId, 'task.started', {
      query: taskRecord.query,
      requestId: taskRecord.requestId ?? null,
      startedAt: new Date().toISOString(),
    })

    try {
      const result = await graph.invoke({
        taskId: taskRecord.taskId,
        requestId: taskRecord.requestId ?? null,
        query: taskRecord.query,
        retryCount: taskRecord.retryCount,
        maxRetryCount: taskRecord.maxRetryCount,
        continueWithoutEvaluation: false,
        feedback: null,
        plannerAttempts: taskRecord.plannerAttempts,
        evaluationAttempts: taskRecord.evaluationAttempts,
        resultValidationAttempts: taskRecord.resultValidationAttempts,
        activePlan: taskRecord.activePlan,
        discoveryCommands: taskRecord.discoveryCommands,
        detailCommands: taskRecord.detailCommands,
        items: [],
        rejectedItems: [],
        evidencePackage: null,
        itemIndex: taskRecord.itemIndex,
        traceEvents: taskRecord.traceEvents,
        errors: taskRecord.errors,
      })

      await syncRunArtifacts(taskRecord.taskId)
      await publishTaskEvent(taskRecord.taskId, result.finalStatus === 'failed' ? 'task.failed' : 'task.completed', {
        finalStatus: result.finalStatus ?? null,
        itemCount: Array.isArray(result.itemIndex) ? result.itemIndex.length : 0,
        errorCount: Array.isArray(result.errors) ? result.errors.length : 0,
      })

      logWorkflowDebugInfo({
        message: 'workflow_completed',
        taskId: taskRecord.taskId,
        requestId: taskRecord.requestId ?? null,
        finalStatus: result.finalStatus ?? null,
        itemCount: Array.isArray(result.itemIndex) ? result.itemIndex.length : 0,
        errorCount: Array.isArray(result.errors) ? result.errors.length : 0,
      })

      return result
    } catch (error) {
      const failedAt = new Date().toISOString()

      await taskStore.updateTask(taskRecord.taskId, (nextTaskRecord) => {
        const code = error?.code ?? 'WORKFLOW_RUN_FAILED'
        const message = error?.message ?? 'Workflow execution failed'
        const hasError = nextTaskRecord.errors.some(
          (entry) => entry.code === code && entry.message === message
        )

        if (!hasError) {
          nextTaskRecord.errors.push(
            createErrorEntry({
              code,
              message,
            })
          )
        }

        nextTaskRecord.status = 'failed'
        nextTaskRecord.finishedAt = failedAt
        nextTaskRecord.progress = {
          ...nextTaskRecord.progress,
          phase: 'failed',
        }
        nextTaskRecord.lastEventAt = failedAt

        if (nextTaskRecord.activeNode) {
          completeNodeHistory(nextTaskRecord, {
            node: nextTaskRecord.activeNode,
            status: code.endsWith('_TIMEOUT') ? 'timed_out' : 'failed',
            finishedAt: failedAt,
            errorCode: code,
            errorMessage: message,
          })
        }

        nextTaskRecord.activeNode = null
        return nextTaskRecord
      })

      await syncRunArtifacts(taskRecord.taskId)
      await publishTaskEvent(taskRecord.taskId, 'task.failed', {
        finalStatus: 'failed',
        code: error?.code ?? 'WORKFLOW_RUN_FAILED',
        errorMessage: error?.message ?? 'Workflow execution failed',
        finishedAt: failedAt,
      })

      logWorkflowDebugError({
        message: 'workflow_failed',
        taskId: taskRecord.taskId,
        requestId: taskRecord.requestId ?? null,
        code: error?.code ?? 'WORKFLOW_RUN_FAILED',
        detail: error?.message ?? 'Workflow execution failed',
      })
      throw error
    }
  }

  return {
    runTask,
  }
}
