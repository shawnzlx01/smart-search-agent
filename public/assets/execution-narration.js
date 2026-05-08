const NODE_PHASES = {
  buildDiscoveryCommands: 'discovery',
  runDiscovery: 'discovery',
  buildDetailCommands: 'detail',
  runDetail: 'detail',
}

const NODE_LABELS = {
  planner: '制定搜索计划',
  evaluator: '评估搜索计划',
  buildDiscoveryCommands: '生成搜索发现命令',
  runDiscovery: '执行搜索发现',
  buildDetailCommands: '生成详情抓取命令',
  runDetail: '执行详情抓取',
  resultValidator: '校验证据覆盖度',
  finalizeTask: '完成任务归档',
  compileWiki: '生成调研报告',
  failTask: '归档失败原因',
}

const PHASE_LABELS = {
  discovery: '搜索发现',
  detail: '详情抓取',
  planning: '计划制定',
  evaluating: '计划评估',
  validating: '结果校验',
  compiling: '报告生成',
  skipped: '已跳过',
}

const COMMAND_STATUS_LABELS = {
  running: '执行中',
  queued: '排队中',
  succeeded: '成功',
  completed: '完成',
  failed: '失败',
  timed_out: '超时',
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value))
}

function commandKey(payload) {
  return payload?.commandId || `${payload?.phase || 'command'}:${payload?.sourceKey || payload?.source || ''}:${payload?.keyword || payload?.targetRef || ''}`
}

function getPhaseFromPayload(payload = {}) {
  return NODE_PHASES[payload.node] || payload.phase || 'execution'
}

function isCommandCompleted(status) {
  return ['succeeded', 'completed', 'failed', 'timed_out'].includes(status)
}

function isCommandFailed(command) {
  return command?.status === 'failed' || command?.status === 'timed_out' || command?.exitCode > 0
}

function formatDuration(ms) {
  if (!Number.isFinite(ms)) {
    return ''
  }

  if (ms < 1000) {
    return `${ms}ms`
  }

  return `${(ms / 1000).toFixed(1)}s`
}

function formatArgv(argv) {
  return Array.isArray(argv) && argv.length > 0 ? `$ ${argv.join(' ')}` : ''
}

function truncateOutput(value) {
  const output = String(value ?? '')

  return output.length > 6000 ? `${output.slice(0, 6000)}\n...` : output
}

function getPhaseCommands(state, phase) {
  return Object.values(state.commands).filter((command) => command.phase === phase)
}

function getPlannedTotal(state, phase) {
  const plannedTotal = state.plannedTotals[phase]
  const commandTotal = getPhaseCommands(state, phase).length

  return Math.max(Number.isFinite(plannedTotal) ? plannedTotal : 0, commandTotal)
}

function addStep(state, step) {
  const existingIndex = state.steps.findIndex((entry) => entry.id === step.id)

  if (existingIndex >= 0) {
    state.steps[existingIndex] = {
      ...state.steps[existingIndex],
      ...step,
    }
    return
  }

  state.steps.push(step)

  if (state.steps.length > 24) {
    state.steps = state.steps.slice(-24)
  }
}

function mergeCommand(state, key, payload, status = null) {
  if (!state.commands[key]) {
    state.commandOrder.push(key)
  }

  state.commands[key] = {
    ...state.commands[key],
    ...payload,
    status: status || payload.status || state.commands[key]?.status || 'running',
  }

  return state.commands[key]
}

function buildProgressFromState(state, phase) {
  const commands = getPhaseCommands(state, phase)
  const total = getPlannedTotal(state, phase)
  const completed = commands.filter((command) => isCommandCompleted(command.status)).length
  const running = commands.filter((command) => command.status === 'running').length
  const failed = commands.filter(isCommandFailed).length

  return formatNarrationProgress({
    total,
    completed,
    running,
    failed,
  })
}

function buildCommandLabel(command) {
  if (command.phase === 'detail') {
    if (command.targetRef) {
      return `详情抓取：${command.targetRef}`
    }

    return `详情抓取：${command.sourceKey || command.source || 'unknown'}`
  }

  if (command.keyword) {
    return `关键词搜索：${command.keyword}`
  }

  return `命令执行：${command.sourceKey || command.source || 'unknown'}`
}

function buildCommandResultText(command) {
  const stdout = truncateOutput(command.stdoutOutput || command.stdoutPreview)
  const stderr = truncateOutput(command.stderrOutput || command.stderrPreview)
  const parts = []

  if (stdout) {
    parts.push(`stdout:\n${stdout}`)
  }

  if (stderr) {
    parts.push(`stderr:\n${stderr}`)
  }

  return parts.join('\n\n') || '等待命令输出...'
}

function buildCommandViews(state) {
  return state.commandOrder
    .map((key) => state.commands[key])
    .filter(Boolean)
    .map((command, index) => ({
      stepId: `command:${state.commandOrder[index]}`,
      command: {
        commandId: command.commandId ?? null,
        phase: command.phase || 'execution',
        source: command.sourceKey || command.source || 'unknown',
        label: buildCommandLabel(command),
        status: command.status || 'running',
        statusLabel: COMMAND_STATUS_LABELS[command.status] || command.status || '执行中',
        duration: formatDuration(command.durationMs),
        exitCode: Number.isInteger(command.exitCode) ? command.exitCode : null,
        argvText: formatArgv(command.argv),
        resultText: buildCommandResultText(command),
      },
    }))
}

function attachCommandViewsToSteps(steps, commandViews) {
  const commandsByStepId = new Map()

  for (const commandView of commandViews) {
    const commands = commandsByStepId.get(commandView.stepId) || []

    commands.push(commandView.command)
    commandsByStepId.set(commandView.stepId, commands)
  }

  return steps.map((step) => {
    const commands = commandsByStepId.get(step.id)

    if (!commands || commands.length === 0) {
      return step
    }

    return {
      ...step,
      commands,
    }
  })
}

function describeCommandTarget(payload = {}) {
  if (payload.keyword) {
    return `关键词「${payload.keyword}」`
  }

  if (payload.targetRef) {
    return `目标 ${payload.targetRef}`
  }

  return payload.sourceKey || payload.source || '系统生成的任务'
}

function buildCommandStep(payload, status) {
  const phase = getPhaseFromPayload(payload)
  const source = payload.sourceKey || payload.source || 'unknown'
  const duration = formatDuration(payload.durationMs)
  const target = payload.keyword || payload.targetRef || source
  const detail = [source, duration].filter(Boolean).join(' · ')
  const failed = status === 'failed' || status === 'timed_out' || payload.exitCode > 0

  if (phase === 'detail') {
    return {
      id: `command:${commandKey(payload)}`,
      kind: 'command',
      commandId: payload.commandId ?? null,
      phase,
      label: failed ? `抓取失败：${target}` : status === 'running' ? `正在抓取：${target}` : `完成详情抓取：${target}`,
      status: failed ? 'failed' : status === 'running' ? 'running' : 'completed',
      detail,
      source,
    }
  }

  return {
    id: `command:${commandKey(payload)}`,
    kind: 'command',
    commandId: payload.commandId ?? null,
    phase,
    label: failed ? `关键词搜索失败：${target}` : status === 'running' ? `正在搜索关键词：${target}` : `完成关键词搜索：${target}`,
    status: failed ? 'failed' : status === 'running' ? 'running' : 'completed',
    detail,
    source,
  }
}

function buildRunningAction(payload = {}) {
  const source = payload.sourceKey || payload.source || '当前来源'

  if (payload.phase === 'detail') {
    return `正在通过 ${source} 抓取 ${describeCommandTarget(payload)}。`
  }

  return `正在通过 ${source} 搜索 ${describeCommandTarget(payload)}。`
}

function buildCompletedAction(payload = {}, failed) {
  const source = payload.sourceKey || payload.source || '当前来源'
  const duration = formatDuration(payload.durationMs)
  const durationText = duration ? `，耗时 ${duration}` : ''
  const target = describeCommandTarget(payload)
  const targetVerbGap = target.startsWith('目标 ') ? ' ' : ''

  if (failed) {
    if (payload.phase === 'detail') {
      return `${source} 的${target}${targetVerbGap}抓取失败，我会继续处理剩余目标。`
    }

    return `${source} 的${target}${targetVerbGap}搜索失败，我会继续处理剩余命令。`
  }

  if (payload.phase === 'detail') {
    return `刚完成 ${source} 的${target}${durationText}。`
  }

  return `刚完成 ${source} 的${target}${durationText}。`
}

function createView(state) {
  const phase = state.activePhase || 'execution'
  const progress = buildProgressFromState(state, phase)
  const commandViews = buildCommandViews(state)

  return {
    title: state.title,
    message: state.message,
    currentAction: state.currentAction,
    status: state.status,
    activePhase: phase,
    progress,
    steps: attachCommandViewsToSteps(state.steps.slice(), commandViews),
    commands: commandViews.map((commandView) => commandView.command),
  }
}

export function createExecutionNarrationState() {
  return {
    status: 'idle',
    title: 'Agent 等待任务',
    message: '发起调研后，我会在这里汇报计划、命令执行和证据整理进度。',
    currentAction: '',
    activePhase: 'execution',
    plannedTotals: {},
    commands: {},
    commandOrder: [],
    steps: [],
  }
}

export function getNarrationPhaseLabel(phase) {
  return PHASE_LABELS[phase] || '任务执行'
}

export function getNarrationNodeLabel(node) {
  return NODE_LABELS[node] || node || '执行步骤'
}

export function formatNarrationProgress({ total = 0, completed = 0, running = 0, failed = 0 } = {}) {
  const safeTotal = Math.max(0, total)
  const safeCompleted = clamp(completed, 0, safeTotal)
  const safeRunning = Math.max(0, running)
  const safeFailed = Math.max(0, failed)
  const remaining = Math.max(0, safeTotal - safeCompleted - safeRunning)
  const parts = [`已完成 ${safeCompleted}/${safeTotal}`]

  if (safeRunning > 0) {
    parts.push(`进行中 ${safeRunning} 个`)
  }

  if (safeFailed > 0) {
    parts.push(`失败 ${safeFailed} 个`)
  }

  if (remaining > 0) {
    parts.push(`还剩 ${remaining} 个`)
  }

  return {
    total: safeTotal,
    completed: safeCompleted,
    running: safeRunning,
    failed: safeFailed,
    remaining,
    percent: safeTotal > 0 ? Math.round((safeCompleted / safeTotal) * 100) : 0,
    label: parts.join('，'),
  }
}

export function applyNarrationEvent(state, event) {
  const payload = event?.payload || {}

  if (event?.type === 'task.started') {
    state.status = 'running'
    state.title = 'Agent 开始调研'
    state.message = payload.query
      ? `我收到问题「${payload.query}」，会先拆解计划，再逐步执行搜索和详情抓取。`
      : '我收到调研任务，会先拆解计划，再逐步执行搜索和详情抓取。'
    state.currentAction = '正在进入任务工作流。'
    state.activePhase = 'planning'
    addStep(state, {
      id: 'task:started',
      kind: 'stage',
      label: '收到调研任务',
      status: 'running',
      detail: payload.query || '',
    })
    return createView(state)
  }

  if (event?.type === 'node.started') {
    const phase = getPhaseFromPayload(payload)
    const nodeLabel = getNarrationNodeLabel(payload.node)

    state.status = 'running'
    state.activePhase = phase
    state.title = `Agent 正在${nodeLabel}`

    if (payload.node === 'runDiscovery') {
      const total = getPlannedTotal(state, 'discovery')
      state.title = 'Agent 正在执行搜索发现'
      state.message = total > 0
        ? `我已经准备好 ${total} 个搜索发现命令，会按来源逐步发现候选结果。`
        : '我开始执行搜索发现，会按来源逐步寻找候选结果。'
      state.currentAction = '正在启动搜索发现批次。'
    } else if (payload.node === 'runDetail') {
      const total = getPlannedTotal(state, 'detail')
      state.title = 'Agent 正在执行详情抓取'
      state.message = total > 0
        ? `我已经准备好 ${total} 个详情抓取命令，会逐条读取候选结果。`
        : '我开始抓取候选结果详情，会优先保留可验证的证据。'
      state.currentAction = '正在启动详情抓取批次。'
    } else {
      state.message = `我正在处理「${nodeLabel}」阶段。`
      state.currentAction = payload.phase ? `当前阶段：${payload.phase}` : ''
    }

    addStep(state, {
      id: `node:${payload.node || 'unknown'}:${payload.attempt ?? 'na'}`,
      kind: 'stage',
      label: `开始${nodeLabel}`,
      status: 'running',
      detail: payload.phase || '',
    })
    return createView(state)
  }

  if (event?.type === 'node.completed') {
    const phase = getPhaseFromPayload(payload)
    const nodeLabel = getNarrationNodeLabel(payload.node)
    const commandCount = payload.summary?.commandCount

    state.status = payload.status === 'failed' ? 'failed' : 'running'
    state.activePhase = phase

    if (payload.node === 'buildDiscoveryCommands' && Number.isFinite(commandCount)) {
      state.plannedTotals.discovery = commandCount
      state.title = 'Agent 已准备搜索发现'
      state.message = `我已经生成 ${commandCount} 个搜索发现命令，接下来会按来源逐步执行。`
      state.currentAction = '等待进入搜索发现批次。'
    } else if (payload.node === 'buildDetailCommands' && Number.isFinite(commandCount)) {
      state.plannedTotals.detail = commandCount
      state.title = 'Agent 已准备详情抓取'
      state.message = `我已经生成 ${commandCount} 个详情抓取命令，接下来会逐条读取候选结果。`
      state.currentAction = '等待进入详情抓取批次。'
    } else if (payload.node === 'runDiscovery') {
      const count = payload.summary?.candidateCount ?? 0
      state.title = 'Agent 完成搜索发现'
      state.message = `搜索发现完成，我整理出 ${count} 个候选结果。`
      state.currentAction = '准备生成详情抓取任务。'
    } else if (payload.node === 'runDetail') {
      const count = payload.summary?.itemCount ?? 0
      state.title = 'Agent 完成详情抓取'
      state.message = `详情抓取完成，目前保留 ${count} 条有效证据。`
      state.currentAction = '准备校验证据覆盖度。'
    } else {
      state.title = `Agent 完成${nodeLabel}`
      state.message = payload.errorMessage || `「${nodeLabel}」阶段完成。`
      state.currentAction = ''
    }

    addStep(state, {
      id: `node:${payload.node || 'unknown'}:${payload.attempt ?? 'na'}`,
      kind: 'stage',
      label: payload.status === 'failed' ? `${nodeLabel}失败` : `完成${nodeLabel}`,
      status: payload.status === 'failed' ? 'failed' : 'completed',
      detail: Number.isFinite(payload.durationMs) ? formatDuration(payload.durationMs) : '',
    })
    return createView(state)
  }

  if (event?.type === 'command.started') {
    const phase = getPhaseFromPayload(payload)
    const key = commandKey(payload)

    state.status = 'running'
    state.activePhase = phase
    mergeCommand(state, key, {
      ...payload,
      phase,
    }, 'running')

    const progress = buildProgressFromState(state, phase)
    const phaseLabel = getNarrationPhaseLabel(phase)

    state.title = `Agent 正在执行${phaseLabel}`
    state.message = `${phaseLabel}进度：${progress.label}。`
    state.currentAction = buildRunningAction({ ...payload, phase })
    addStep(state, buildCommandStep({ ...payload, phase }, 'running'))
    return createView(state)
  }

  if (event?.type === 'command.completed') {
    const phase = getPhaseFromPayload(payload)
    const key = commandKey(payload)
    const status = payload.status || 'completed'
    const failed = status === 'failed' || status === 'timed_out' || payload.exitCode > 0

    state.status = 'running'
    state.activePhase = phase
    mergeCommand(state, key, {
      ...payload,
      phase,
    }, status)

    const progress = buildProgressFromState(state, phase)
    const phaseLabel = getNarrationPhaseLabel(phase)

    state.title = `Agent 正在执行${phaseLabel}`
    state.message = `${phaseLabel}进度：${progress.label}。`
    state.currentAction = buildCompletedAction({ ...payload, phase }, failed)
    addStep(state, buildCommandStep({ ...payload, phase }, failed ? 'failed' : 'completed'))
    return createView(state)
  }

  if (event?.type === 'tool.output.delta') {
    const key = payload.commandId || commandKey(payload)
    const existingCommand = state.commands[key] || {}
    const stream = payload.stream === 'stderr' ? 'stderrOutput' : 'stdoutOutput'
    const previousOutput = existingCommand[stream] || ''
    const phase = existingCommand.phase || payload.phase || state.activePhase || 'execution'

    mergeCommand(state, key, {
      commandId: payload.commandId ?? existingCommand.commandId ?? null,
      sourceKey: payload.name ?? existingCommand.sourceKey ?? existingCommand.source ?? null,
      phase,
      [stream]: truncateOutput(`${previousOutput}${String(payload.content ?? '')}`),
    }, existingCommand.status || 'running')

    return createView(state)
  }

  if (event?.type === 'wiki.completed') {
    state.status = 'running'
    state.activePhase = 'compiling'
    state.title = 'Agent 已生成调研结果'
    state.message = `报告已生成 ${payload.pageCount || 0} 个页面，我会整理最终回答和关键证据。`
    state.currentAction = '正在收尾任务结果。'
    addStep(state, {
      id: 'wiki:completed',
      kind: 'stage',
      label: '生成调研报告',
      status: 'completed',
      detail: payload.pageCount ? `${payload.pageCount} 个页面` : '',
    })
    return createView(state)
  }

  if (event?.type === 'item.accepted') {
    const title = payload.title || '未命名来源'
    const source = payload.sourceKey || payload.source || 'unknown'
    const score = Number.isFinite(payload.score) ? `质量分 ${payload.score}` : ''

    state.status = 'running'
    state.activePhase = 'detail'
    state.title = 'Agent 找到可用证据'
    state.message = `我保留了一个可用来源：「${title}」。`
    state.currentAction = '正在继续抓取和筛选剩余来源。'
    addStep(state, {
      id: `item:${payload.itemId || payload.url || title}`,
      kind: 'evidence',
      label: `保留证据：${title}`,
      status: 'completed',
      detail: [source, score].filter(Boolean).join(' · '),
    })
    return createView(state)
  }

  if (event?.type === 'task.data_ready') {
    const itemCount = payload.itemCount ?? 0
    const errorCount = payload.errorCount ?? 0
    const reportSkipped = payload.reportStatus === 'skipped'

    state.status = 'running'
    state.activePhase = reportSkipped ? 'skipped' : 'compiling'
    state.title = 'Agent 已抓取到可用资料'
    state.message = reportSkipped
      ? `我已经保留 ${itemCount} 条可用证据，已跳过报告生成。`
      : `我已经保留 ${itemCount} 条可用证据，正在整理报告。`
    state.currentAction = '右侧数据面板可以先查看已抓取来源。'
    addStep(state, {
      id: 'task:data-ready',
      kind: 'stage',
      label: '资料可用',
      status: 'completed',
      detail: [
        `有效证据 ${itemCount} 条`,
        errorCount > 0 ? `错误/重试 ${errorCount} 个` : '',
      ].filter(Boolean).join(' · '),
    })
    return createView(state)
  }

  if (event?.type === 'task.completed' || event?.type === 'task.failed') {
    const failed = event.type === 'task.failed' || payload.finalStatus === 'failed'

    state.status = failed ? 'failed' : 'completed'
    state.activePhase = 'execution'
    state.title = failed ? 'Agent 执行失败' : 'Agent 完成调研任务'
    state.message = failed
      ? `任务没有完成，已记录 ${payload.errorCount ?? 0} 个错误或重试信息。`
      : `任务完成，已整理 ${payload.itemCount ?? 0} 条有效证据。`
    state.currentAction = failed ? '可以查看失败阶段和命令输出定位原因。' : '最终回答和右侧证据详情已经可以查看。'
    addStep(state, {
      id: 'task:finished',
      kind: 'stage',
      label: failed ? '任务失败' : '任务完成',
      status: failed ? 'failed' : 'completed',
      detail: `有效证据 ${payload.itemCount ?? 0} 条`,
    })
    return createView(state)
  }

  return createView(state)
}
