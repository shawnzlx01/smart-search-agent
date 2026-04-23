import { END, START, StateGraph, StateSchema } from '@langchain/langgraph'
import { z } from 'zod'
import { createPlannerAgent } from './planner.js'
import { createEvaluatorAgent } from './evaluator.js'
import { createCommandExecutor } from '../lib/command-executor.js'
import { createSourceCatalog } from '../lib/source-catalog.js'
import { createWikiCompiler } from '../lib/wiki-compiler.js'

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
  activePlan: z.any().nullable().default(null),
  discoveryCommands: z.array(z.any()).default(() => []),
  discoveryCandidates: z.array(z.any()).default(() => []),
  detailCommands: z.array(z.any()).default(() => []),
  detailRuns: z.array(z.any()).default(() => []),
  items: z.array(z.any()).default(() => []),
  itemIndex: z.array(z.any()).default(() => []),
  errors: z.array(z.any()).default(() => []),
  finalStatus: z.string().default('queued'),
})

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

function logWorkflow(level, entry) {
  const logger = level === 'error' ? console.error : console.log
  logger(JSON.stringify({ level, ...entry }))
}

function logWorkflowInfo(entry) {
  logWorkflow('info', entry)
}

function logWorkflowError(entry) {
  logWorkflow('error', entry)
}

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
    score: evaluation?.score ?? null,
    problems: Array.isArray(evaluation?.problems) ? evaluation.problems : [],
    keywordAdvice: Array.isArray(evaluation?.keywordAdvice) ? evaluation.keywordAdvice : [],
    sourceAdvice: Array.isArray(evaluation?.sourceAdvice) ? evaluation.sourceAdvice : [],
    retryReason: evaluation?.retryReason ?? '',
    retryCount,
    nextAction,
  }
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

function summarizeCommandRun(commandRun) {
  return {
    commandId: commandRun.commandId,
    phase: commandRun.phase,
    sourceKey: commandRun.sourceKey,
    keyword: commandRun.keyword ?? null,
    targetRef: commandRun.targetRef ?? null,
    status: commandRun.status,
    exitCode: commandRun.exitCode,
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

async function runWithConcurrency(items, limit, worker) {
  const results = new Array(items.length)
  let cursor = 0

  async function next() {
    const index = cursor

    if (index >= items.length) {
      return
    }

    cursor += 1
    results[index] = await worker(items[index], index)
    await next()
  }

  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, () => next()))
  return results
}

export function createWorkflowRunner({
  taskStore,
  sourceCatalog = createSourceCatalog(),
  planner = createPlannerAgent({ sourceCatalog }),
  evaluator = createEvaluatorAgent({ sourceCatalog }),
  commandExecutor = createCommandExecutor(),
  wikiCompiler = createWikiCompiler(),
  targetItemCount = 100,
  discoveryConcurrency = 3,
  detailConcurrency = 2,
} = {}) {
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
      return taskRecord
    })

    return startedAt
  }

  async function markNodeFinished(
    taskId,
    { node, attempt = null, status, phase, taskStatus, summary = null, errorCode = null, errorMessage = null, mutate }
  ) {
    const finishedAt = new Date().toISOString()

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

    return finishedAt
  }

  async function plannerNode(state) {
    const attempt = state.plannerAttempts.length + 1
    logWorkflowInfo({
      message: 'workflow_node_started',
      taskId: state.taskId,
      requestId: state.requestId,
      node: 'planner',
      attempt,
    })
    await markNodeStarted(state.taskId, {
      node: 'planner',
      attempt,
      phase: 'planning',
      status: 'planning',
    })
    const plan = await planner.plan({
      query: state.query,
      feedback: state.feedback,
      attempt,
    })
    const nextPlannerAttempts = [...state.plannerAttempts, { attempt, ...plan }]

    await markNodeFinished(state.taskId, {
      node: 'planner',
      attempt,
      status: 'completed',
      phase: 'planning',
      taskStatus: 'planning',
      summary: summarizePlan(plan),
      mutate(taskRecord) {
        taskRecord.retryCount = state.retryCount
        taskRecord.plannerAttempts = nextPlannerAttempts
        taskRecord.activePlan = plan
      },
    })

    logWorkflowInfo({
      message: 'workflow_node_completed',
      taskId: state.taskId,
      requestId: state.requestId,
      node: 'planner',
      attempt,
      output: summarizePlan(plan),
    })

    return {
      activePlan: plan,
      plannerAttempts: nextPlannerAttempts,
    }
  }

  async function evaluatorNode(state) {
    const attempt = state.evaluationAttempts.length + 1
    logWorkflowInfo({
      message: 'workflow_node_started',
      taskId: state.taskId,
      requestId: state.requestId,
      node: 'evaluator',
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
      const nextEvaluationAttempts = [...state.evaluationAttempts, { attempt, ...evaluation }]
      const nextRetryCount = evaluation.isMatch ? state.retryCount : state.retryCount + 1
      const nextAction = evaluation.isMatch
        ? 'buildDiscoveryCommands'
        : nextRetryCount <= state.maxRetryCount
          ? 'planner'
          : 'failTask'

      await markNodeFinished(state.taskId, {
        node: 'evaluator',
        attempt,
        status: 'completed',
        phase: 'evaluating',
        taskStatus: 'evaluating',
        summary: summarizeEvaluation(evaluation, nextAction, nextRetryCount),
        mutate(taskRecord) {
          taskRecord.retryCount = nextRetryCount
          taskRecord.evaluationAttempts = nextEvaluationAttempts
        },
      })

      logWorkflowInfo({
        message: 'workflow_node_completed',
        taskId: state.taskId,
        requestId: state.requestId,
        node: 'evaluator',
        attempt,
        output: summarizeEvaluation(evaluation, nextAction, nextRetryCount),
      })

      return {
        evaluationAttempts: nextEvaluationAttempts,
        feedback: evaluation.isMatch ? null : evaluation,
        retryCount: nextRetryCount,
        continueWithoutEvaluation: false,
      }
    } catch (error) {
      if (error?.code !== 'EVALUATOR_TIMEOUT') {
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

      logWorkflowError({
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

      return {
        evaluationAttempts: [...state.evaluationAttempts, timeoutAttempt],
        errors,
        feedback: null,
        continueWithoutEvaluation: true,
      }
    }
  }

  async function buildDiscoveryCommandsNode(state) {
    logWorkflowInfo({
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

    logWorkflowInfo({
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
    logWorkflowInfo({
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
        const result = await commandExecutor.execute(command)
        const commandRun = {
          ...command,
          ...result,
          status: result.exitCode === 0 ? 'succeeded' : 'failed',
        }

        logWorkflowInfo({
          message: 'workflow_command_completed',
          taskId: state.taskId,
          requestId: state.requestId,
          ...summarizeCommandRun(commandRun),
        })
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

    const discoveryCandidates = dedupeCandidates(nextCandidates).slice(0, targetItemCount)

    await taskStore.writePhaseCommands(state.taskId, 'discovery', commandRuns)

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

    logWorkflowInfo({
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
    logWorkflowInfo({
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

    logWorkflowInfo({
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
    logWorkflowInfo({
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
    const detailRuns = await runWithConcurrency(state.detailCommands, detailConcurrency, async (command) => {
      const result = await commandExecutor.execute(command)
      const commandRun = {
        ...command,
        ...result,
        status: result.exitCode === 0 ? 'succeeded' : 'failed',
      }

      logWorkflowInfo({
        message: 'workflow_command_completed',
        taskId: state.taskId,
        requestId: state.requestId,
        ...summarizeCommandRun(commandRun),
      })
      return commandRun
    })
    const items = sourceCatalog.normalizeItems({
      taskId: state.taskId,
      candidates: state.discoveryCandidates,
      detailRuns,
      createItemId,
      errors,
    })

    await taskStore.writePhaseCommands(state.taskId, 'detail', detailRuns)
    await taskStore.writeItems(state.taskId, items)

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

    const finalStatus =
      items.length === 0
        ? 'failed'
        : errors.length > 0
          ? 'completed_with_errors'
          : 'completed'

    await markNodeFinished(state.taskId, {
      node: 'runDetail',
      status: 'completed',
      phase: items.length === 0 ? 'failed' : 'compiling_wiki',
      taskStatus: items.length === 0 ? 'failed' : 'compiling_wiki',
      summary: summarizeItems(items, finalStatus),
      mutate(taskRecord, finishedAt) {
        if (items.length === 0) {
          taskRecord.finishedAt = finishedAt
        }
        taskRecord.detailCommands = detailRuns
        taskRecord.itemIndex = mergeItemIndex(items)
        taskRecord.errors = errors
        taskRecord.progress = {
          ...taskRecord.progress,
          detailDone: detailRuns.length,
          itemCount: items.length,
        }
      },
    })

    logWorkflowInfo({
      message: 'workflow_node_completed',
      taskId: state.taskId,
      requestId: state.requestId,
      node: 'runDetail',
      output: summarizeItems(items, finalStatus),
    })

    return {
      detailRuns,
      items,
      itemIndex: mergeItemIndex(items),
      errors,
      finalStatus,
    }
  }

  async function compileWikiNode(state) {
    logWorkflowInfo({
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
      await markNodeFinished(state.taskId, {
        node: 'compileWiki',
        status: 'completed',
        phase: state.finalStatus,
        taskStatus: state.finalStatus,
        summary: summarizeWiki(null),
        mutate(taskRecord, finishedAt) {
          taskRecord.finishedAt = finishedAt
        },
      })

      logWorkflowInfo({
        message: 'workflow_node_completed',
        taskId: state.taskId,
        requestId: state.requestId,
        node: 'compileWiki',
        output: summarizeWiki(null),
      })

      return {
        finalStatus: state.finalStatus,
        errors: state.errors,
        itemIndex: state.itemIndex,
      }
    }

    try {
      const wikiArtifacts = await wikiCompiler.compile({
        query: state.query,
        items: state.items,
        plan: state.activePlan,
      })
      const manifest = await taskStore.writeWikiArtifacts(state.taskId, wikiArtifacts)

      await markNodeFinished(state.taskId, {
        node: 'compileWiki',
        status: 'completed',
        phase: state.finalStatus,
        taskStatus: state.finalStatus,
        summary: summarizeWiki(manifest),
        mutate(taskRecord, finishedAt) {
          taskRecord.finishedAt = finishedAt
        },
      })

      logWorkflowInfo({
        message: 'workflow_node_completed',
        taskId: state.taskId,
        requestId: state.requestId,
        node: 'compileWiki',
        output: summarizeWiki(manifest),
      })

      return {
        finalStatus: state.finalStatus,
        errors: state.errors,
        itemIndex: state.itemIndex,
      }
    } catch (error) {
      const wikiError = createErrorEntry({
        code: 'WIKI_COMPILE_FAILED',
        message: error?.message ?? 'Wiki compilation failed',
      })
      const errors = [...state.errors, wikiError]
      const finalStatus = state.finalStatus === 'failed' ? 'failed' : 'completed_with_errors'

      await markNodeFinished(state.taskId, {
        node: 'compileWiki',
        status: 'failed',
        phase: finalStatus,
        taskStatus: finalStatus,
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

      logWorkflowError({
        message: 'workflow_node_completed',
        taskId: state.taskId,
        requestId: state.requestId,
        node: 'compileWiki',
        output: {
          finalStatus,
          errorCode: wikiError.code,
          errorMessage: wikiError.message,
        },
      })

      return {
        finalStatus,
        errors,
        itemIndex: state.itemIndex,
      }
    }
  }

  async function failTaskNode(state) {
    logWorkflowInfo({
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
    const errors = [
      ...state.errors,
      createErrorEntry({
        code: 'PLAN_EVALUATION_FAILED',
        message: latestEvaluation?.retryReason || 'Search plan did not pass evaluation',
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
        retryReason: latestEvaluation?.retryReason || 'Search plan did not pass evaluation',
      },
      mutate(taskRecord, finishedAt) {
        taskRecord.finishedAt = finishedAt
        taskRecord.errors = errors
      },
    })

    logWorkflowError({
      message: 'workflow_node_completed',
      taskId: state.taskId,
      requestId: state.requestId,
      node: 'failTask',
      output: {
        finalStatus: 'failed',
        errorCount: errors.length,
        retryReason: latestEvaluation?.retryReason || 'Search plan did not pass evaluation',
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

    if (latestEvaluation?.isMatch) {
      return 'buildDiscoveryCommands'
    }

    if (state.retryCount <= state.maxRetryCount) {
      return 'planner'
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
    .addEdge('runDetail', 'compileWiki')
    .addEdge('compileWiki', END)
    .addEdge('failTask', END)
    .compile()

  async function runTask(taskId) {
    const taskRecord = await taskStore.getTask(taskId)

    if (!taskRecord) {
      throw new Error(`TASK_NOT_FOUND:${taskId}`)
    }

    logWorkflowInfo({
      message: 'workflow_started',
      taskId: taskRecord.taskId,
      requestId: taskRecord.requestId ?? null,
      query: taskRecord.query,
    })

    try {
      const result = await graph.invoke({
        taskId: taskRecord.taskId,
        requestId: taskRecord.requestId ?? null,
        query: taskRecord.query,
        retryCount: taskRecord.retryCount,
        maxRetryCount: taskRecord.maxRetryCount,
        continueWithoutEvaluation: false,
        plannerAttempts: taskRecord.plannerAttempts,
        evaluationAttempts: taskRecord.evaluationAttempts,
        activePlan: taskRecord.activePlan,
        discoveryCommands: taskRecord.discoveryCommands,
        detailCommands: taskRecord.detailCommands,
        items: [],
        itemIndex: taskRecord.itemIndex,
        errors: taskRecord.errors,
      })

      logWorkflowInfo({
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

      logWorkflowError({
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
