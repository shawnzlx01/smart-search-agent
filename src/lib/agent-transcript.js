const DEFAULT_TEXT_CHUNK_SIZE = 28

function createId(prefix) {
  return `${prefix}_${crypto.randomUUID().slice(0, 8)}`
}

function createStableId(prefix, value) {
  const cleanValue = String(value || createId('entry'))
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 80)

  return `${prefix}_${cleanValue || crypto.randomUUID().slice(0, 8)}`
}

function splitText(text, chunkSize = DEFAULT_TEXT_CHUNK_SIZE) {
  const value = String(text || '').trim()

  if (!value) {
    return []
  }

  const chunks = []
  let cursor = 0

  while (cursor < value.length) {
    chunks.push(value.slice(cursor, cursor + chunkSize))
    cursor += chunkSize
  }

  return chunks
}

function messageEvents({ messageId = createId('msg'), phase, title, text }) {
  const chunks = splitText(text)

  if (chunks.length === 0) {
    return []
  }

  return [
    {
      type: 'assistant.message.started',
      payload: {
        messageId,
        phase,
        title,
      },
    },
    ...chunks.map((content, index) => ({
      type: 'assistant.message.delta',
      payload: {
        messageId,
        phase,
        content,
        deltaIndex: index,
      },
    })),
    {
      type: 'assistant.message.completed',
      payload: {
        messageId,
        phase,
        title,
      },
    },
  ]
}

function labelForNode(node) {
  const labels = {
    planningAgent: '制定并复核搜索计划',
    planner: '制定搜索计划',
    evaluator: '评估搜索计划',
    buildDiscoveryCommands: '准备搜索工具',
    runDiscovery: '执行搜索发现',
    buildDetailCommands: '准备读取工具',
    runDetail: '读取来源内容',
    resultValidator: '校验证据质量',
    compileWiki: '生成 Wiki 报告',
    failTask: '归档失败原因',
  }

  return labels[node] || node || '执行步骤'
}

function textForNodeStarted(payload) {
  if (payload.node === 'planningAgent') {
    return '我先拆解问题，制定检索计划，并在内部完成一次复核后再开始调用搜索工具。'
  }

  if (payload.node === 'planner') {
    return '我先拆解你的问题，明确要覆盖的主题、关键词和信息源，然后生成一组可执行的检索计划。'
  }

  if (payload.node === 'evaluator') {
    return '我正在检查这个检索计划是否足够贴近问题，避免后面调用工具时跑偏。'
  }

  if (payload.node === 'buildDiscoveryCommands') {
    return '计划通过后，我把它转换成具体的搜索工具调用，准备开始发现候选来源。'
  }

  if (payload.node === 'runDiscovery') {
    return '现在开始调用搜索工具。我会整理工具输入和输出摘要，作为后续判断依据。'
  }

  if (payload.node === 'buildDetailCommands') {
    return '我已经拿到候选来源，接下来会为每个有价值的来源准备读取和详情抓取工具。'
  }

  if (payload.node === 'runDetail') {
    return '现在读取候选来源的正文和详情，并筛掉内容不足或和问题不匹配的结果。'
  }

  if (payload.node === 'resultValidator') {
    return '我正在校验当前证据是否足够回答问题，包括覆盖面、可信度和是否需要补搜。'
  }

  if (payload.node === 'compileWiki') {
    return '证据通过后，我开始把资料整理成 Wiki，并准备输出最终回答。'
  }

  if (payload.node === 'failTask') {
    return '我正在整理失败原因和已经保留下来的中间结果，方便你继续查看当前任务状态。'
  }

  return `我进入「${labelForNode(payload.node)}」阶段，继续推进这个 Agent 任务。`
}

function textForNodeCompleted(payload) {
  const summary = payload.summary || {}

  if (payload.status === 'failed') {
    return `${labelForNode(payload.node)}失败：${payload.errorMessage || payload.errorCode || '执行过程中出现错误'}。我会记录原因并继续走兜底流程。`
  }

  if (payload.node === 'planner') {
    const keywords = Array.isArray(summary.keywords) ? summary.keywords.slice(0, 3).join('、') : ''
    const sources = Array.isArray(summary.sourceKeys) ? summary.sourceKeys.slice(0, 3).join('、') : ''

    return `计划已经制定好，重点是「${summary.focusTopic || '当前问题'}」。我会优先使用 ${sources || '可用信息源'}，围绕 ${keywords || '核心关键词'} 开始检索。`
  }

  if (payload.node === 'planningAgent') {
    const keywords = Array.isArray(summary.keywords) ? summary.keywords.slice(0, 3).join('、') : ''
    const sources = Array.isArray(summary.sourceKeys) ? summary.sourceKeys.slice(0, 3).join('、') : ''

    return `计划和复核已经完成，重点是「${summary.focusTopic || '当前问题'}」。我会优先使用 ${sources || '可用信息源'}，围绕 ${keywords || '核心关键词'} 开始检索。`
  }

  if (payload.node === 'evaluator') {
    return summary.decision === 'accept'
      ? `计划评估通过，相关性分数 ${summary.score ?? '可用'}。我会开始执行工具调用。`
      : '计划评估给出了修正建议，我会根据反馈调整检索方向或带着降级标记继续推进。'
  }

  if (payload.node === 'buildDiscoveryCommands' || payload.node === 'buildDetailCommands') {
    return `工具调用已经排好队，共 ${summary.commandCount ?? 0} 个。接下来我会逐个运行，并把结果实时写回这里。`
  }

  if (payload.node === 'runDiscovery') {
    return `搜索发现完成，找到 ${summary.candidateCount ?? 0} 个候选来源，记录了 ${summary.errorCount ?? 0} 个错误或重试。`
  }

  if (payload.node === 'runDetail') {
    return `来源读取完成，目前保留 ${summary.itemCount ?? 0} 条有效证据，后面会继续做质量校验。`
  }

  if (payload.node === 'resultValidator') {
    return summary.decision === 'accept'
      ? `证据校验通过，满意度 ${summary.satisfactionScore ?? '可用'}，覆盖率 ${summary.coverageScore ?? '可用'}。`
      : `证据校验发现缺口：${summary.retryReason || '需要补充更多来源'}。我会按规则决定是否补搜。`
  }

  if (payload.node === 'compileWiki') {
    return `Wiki 报告已经生成，共 ${summary.pageCount ?? 0} 个页面。我会基于这些材料继续输出最终结论。`
  }

  return `${labelForNode(payload.node)}完成，我继续进入下一步。`
}

function labelForCommand(payload) {
  if (payload.phase === 'discovery') {
    return '搜索发现'
  }

  if (payload.phase === 'detail') {
    return '读取来源'
  }

  return '工具调用'
}

function inputSummaryForCommand(payload) {
  if (payload.keyword) {
    return `关键词：${payload.keyword}`
  }

  if (payload.targetRef) {
    return `目标：${payload.targetRef}`
  }

  if (Array.isArray(payload.argv) && payload.argv.length > 0) {
    return `命令：${payload.argv.join(' ')}`
  }

  return `${payload.phase || 'command'} 工具调用`
}

function outputSummaryForCommand(payload) {
  const status = payload.status || 'completed'
  const duration = Number.isFinite(payload.durationMs) ? `，耗时 ${payload.durationMs}ms` : ''
  const exit = Number.isInteger(payload.exitCode) ? `，退出码 ${payload.exitCode}` : ''
  const preview = payload.stdoutPreview || payload.stderrPreview || ''
  const previewText = preview ? `。输出摘要：${preview.slice(0, 120)}` : ''

  return `工具调用${status === 'succeeded' ? '完成' : '结束'}${duration}${exit}${previewText}`
}

function commandStartedEvents(payload) {
  const toolCallId = createStableId('tool', payload.commandId)
  const inputSummary = inputSummaryForCommand(payload)

  return [
    ...messageEvents({
      messageId: createStableId('msg_tool_intro', payload.commandId),
      phase: 'tool_call',
      title: labelForCommand(payload),
      text: `我现在调用「${payload.sourceKey || payload.source || payload.phase || '工具'}」来处理：${inputSummary}。`,
    }),
    {
      type: 'tool.call.started',
      payload: {
        toolCallId,
        commandId: payload.commandId ?? null,
        name: payload.sourceKey || payload.source || payload.phase || 'tool',
        label: labelForCommand(payload),
        status: 'running',
        inputSummary,
      },
    },
    {
      type: 'tool.call.delta',
      payload: {
        toolCallId,
        commandId: payload.commandId ?? null,
        content: inputSummary,
      },
    },
  ]
}

function commandCompletedEvents(payload) {
  const toolCallId = createStableId('tool', payload.commandId)
  const outputSummary = outputSummaryForCommand(payload)

  return [
    {
      type: payload.status === 'failed' ? 'tool.call.failed' : 'tool.call.completed',
      payload: {
        toolCallId,
        commandId: payload.commandId ?? null,
        name: payload.sourceKey || payload.source || payload.phase || 'tool',
        label: labelForCommand(payload),
        status: payload.status || 'completed',
        outputSummary,
        errorSummary: payload.status === 'failed' ? outputSummary : null,
      },
    },
    ...messageEvents({
      messageId: createStableId('msg_tool_result', payload.commandId),
      phase: 'tool_result',
      title: `${labelForCommand(payload)}结果`,
      text: outputSummary,
    }),
  ]
}

function itemAcceptedEvents(payload) {
  return messageEvents({
    messageId: createStableId('msg_item', payload.itemId || payload.url || payload.title),
    phase: 'evidence',
    title: '发现有效证据',
    text: `我找到一个可用来源：「${payload.title || '未命名结果'}」。来源是 ${payload.sourceKey || payload.source || 'unknown'}，质量分 ${payload.score ?? '未评分'}。`,
  })
}

function wikiCompletedEvents(payload) {
  const events = messageEvents({
    messageId: createStableId('msg_wiki', payload.indexUrl || payload.pageCount || 'completed'),
    phase: 'artifact',
    title: 'Wiki 报告已生成',
    text: `资料已经整理成 Wiki 报告，共 ${payload.pageCount ?? 0} 个页面。我会继续把关键发现组织成最终回答。`,
  })

  if (payload.indexUrl) {
    events.push({
      type: 'artifact.created',
      payload: {
        artifactType: 'wiki',
        title: 'Wiki 总览',
        url: payload.indexUrl,
      },
    })
  }

  return events
}

function taskCompletedEvents(payload) {
  const finalAnswer = payload.finalAnswer || null
  const failed = payload.finalStatus === 'failed'
  const text = finalAnswer?.summary || (
    failed
      ? `任务没有成功完成。我保留了 ${payload.itemCount ?? 0} 条有效证据，并记录 ${payload.errorCount ?? 0} 个错误或重试。`
      : `任务完成。我保留了 ${payload.itemCount ?? 0} 条有效证据，并记录 ${payload.errorCount ?? 0} 个错误或重试。`
  )

  return messageEvents({
    messageId: createStableId('msg_final', payload.taskId || payload.finalStatus || 'completed'),
    phase: 'final_answer',
    title: failed ? '任务失败' : '最终回答',
    text,
  })
}

export function buildTranscriptEvents(type, payload = {}) {
  if (type === 'task.started') {
    return messageEvents({
      messageId: createStableId('msg_task', payload.requestId || payload.query || 'started'),
      phase: 'task',
      title: '开始处理调研任务',
      text: `我收到问题：「${payload.query || '当前任务'}」。我会先拆解问题，再规划检索、调用工具、校验证据，最后给出完整回答。`,
    })
  }

  if (type === 'node.started') {
    return messageEvents({
      messageId: createStableId('msg_node_start', `${payload.node}_${payload.attempt ?? 0}_${payload.startedAt ?? ''}`),
      phase: payload.node || 'node',
      title: labelForNode(payload.node),
      text: textForNodeStarted(payload),
    })
  }

  if (type === 'node.completed') {
    return messageEvents({
      messageId: createStableId('msg_node_done', `${payload.node}_${payload.attempt ?? 0}_${payload.finishedAt ?? ''}`),
      phase: payload.node || 'node',
      title: `${labelForNode(payload.node)}完成`,
      text: textForNodeCompleted(payload),
    })
  }

  if (type === 'command.started') {
    return commandStartedEvents(payload)
  }

  if (type === 'command.completed') {
    return commandCompletedEvents(payload)
  }

  if (type === 'item.accepted') {
    return itemAcceptedEvents(payload)
  }

  if (type === 'wiki.completed') {
    return wikiCompletedEvents(payload)
  }

  if (type === 'task.completed' || type === 'task.failed') {
    return taskCompletedEvents(payload)
  }

  return []
}
