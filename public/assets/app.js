import {
  collectArtifactGroups,
  getArtifactSourceUrl,
  getArtifactTitle,
  parseArtifactMarkdown,
} from './artifacts.js'

const messagesEl = document.querySelector('#messages')
const searchForm = document.querySelector('#searchForm')
const historyForm = document.querySelector('#historyForm')
const queryInput = document.querySelector('#queryInput')
const taskIdInput = document.querySelector('#taskIdInput')
const connectionStatus = document.querySelector('#connectionStatus')
const runtimeLabel = document.querySelector('#runtimeLabel')
const recentTasksButton = document.querySelector('#recentTasksButton')
const recentTasksPanel = document.querySelector('#recentTasksPanel')
const currentTaskLabel = document.querySelector('#currentTaskLabel')
const examplePrompts = document.querySelectorAll('.example-prompt')
const artifactPanelTitle = document.querySelector('#artifactPanelTitle')
const artifactBackButton = document.querySelector('#artifactBackButton')
const artifactContent = document.querySelector('#artifactContent')

artifactContent.dataset.panelLabel = '平台抓取数据'
artifactContent.classList.add('platform-data')

const NODE_LABELS = {
  planner: '制定搜索计划',
  evaluator: '评估搜索计划',
  buildDiscoveryCommands: '生成搜索命令',
  runDiscovery: '执行搜索发现',
  buildDetailCommands: '生成详情抓取命令',
  runDetail: '抓取详情内容',
  resultValidator: '校验结果质量',
  compileWiki: '生成调研报告',
  failTask: '归档失败原因',
}

const state = {
  taskId: null,
  socket: null,
  pollTimer: null,
  runtimeTimer: null,
  startedAt: null,
  seenEvents: new Set(),
  hasTranscriptEvents: false,
  assistantMessages: new Map(),
  toolMessages: new Map(),
  stepMessages: new Map(),
  commandMessages: new Map(),
  artifactView: 'list',
  artifactGroups: [],
  selectedArtifact: null,
  artifactDetailCache: new Map(),
  artifactLoadingUrl: null,
  artifactError: null,
  resultKeys: new Set(),
  finalized: false,
  metrics: {
    commandTotal: 0,
    commandDone: 0,
    itemCount: 0,
    errorCount: 0,
  },
}

function createElement(tag, className, text) {
  const element = document.createElement(tag)

  if (className) {
    element.className = className
  }

  if (text !== undefined) {
    element.textContent = text
  }

  return element
}

function clearMessages() {
  messagesEl.innerHTML = ''
}

function scrollToBottom() {
  messagesEl.scrollTop = messagesEl.scrollHeight
}

function setConnectionStatus(label, mode = '') {
  connectionStatus.textContent = label
  connectionStatus.className = ['status-pill', mode].filter(Boolean).join(' ')
}

function updateRecentTaskSelection() {
  for (const button of recentTasksPanel.querySelectorAll('.recent-task')) {
    button.classList.toggle('active', button.dataset.taskId === state.taskId)
  }
}

function setCurrentTask(label) {
  currentTaskLabel.textContent = label || '尚未开始'
  updateRecentTaskSelection()
}

function formatTime(value) {
  if (!value) {
    return ''
  }

  return new Intl.DateTimeFormat('zh-CN', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).format(new Date(value))
}

function formatDuration(ms) {
  if (!Number.isFinite(ms)) {
    return '进行中'
  }

  if (ms < 1000) {
    return `${ms}ms`
  }

  return `${(ms / 1000).toFixed(1)}s`
}

function formatRuntime(startedAt) {
  if (!startedAt) {
    return '00:00'
  }

  const seconds = Math.max(0, Math.floor((Date.now() - Date.parse(startedAt)) / 1000))
  const minutes = Math.floor(seconds / 60)
  const restSeconds = seconds % 60

  return `${String(minutes).padStart(2, '0')}:${String(restSeconds).padStart(2, '0')}`
}

function resetRuntime(startedAt) {
  state.startedAt = startedAt || new Date().toISOString()
  clearInterval(state.runtimeTimer)
  runtimeLabel.textContent = formatRuntime(state.startedAt)
  state.runtimeTimer = setInterval(() => {
    runtimeLabel.textContent = formatRuntime(state.startedAt)
  }, 1000)
}

function stopRuntime() {
  clearInterval(state.runtimeTimer)
  state.runtimeTimer = null
}

function addMessage(role, content, { compact = false } = {}) {
  const message = createElement('article', `message ${role}-message${compact ? ' compact' : ''}`)
  const avatar = createElement('div', 'avatar', role === 'user' ? '你' : 'AI')
  const bubble = createElement('div', 'bubble')

  if (typeof content === 'string') {
    bubble.append(createElement('p', '', content))
  } else {
    bubble.append(content)
  }

  message.append(avatar, bubble)
  messagesEl.append(message)
  scrollToBottom()

  return { message, bubble }
}

function addUserMessage(text) {
  addMessage('user', text)
}

function createStreamingAssistantMessage({ messageId, phase = '', title = 'Agent 输出' }) {
  const content = createElement('div', 'assistant-content transcript-message')
  const kicker = createElement('p', 'message-kicker', phase === 'final_answer' ? '最终回答' : 'Agent')
  const titleEl = createElement('h2', '', title)
  const textEl = createElement('p', 'transcript-text')
  const cursor = createElement('span', 'streaming-cursor', '')

  textEl.append(cursor)
  content.append(kicker, titleEl, textEl)

  const { message, bubble } = addMessage('assistant', content, { compact: phase !== 'final_answer' })
  const entry = {
    message,
    bubble,
    content,
    titleEl,
    textEl,
    cursor,
    text: '',
    phase,
  }

  state.assistantMessages.set(messageId, entry)
  return entry
}

function startTranscriptMessage(payload) {
  const messageId = payload.messageId

  if (!messageId || state.assistantMessages.has(messageId)) {
    return
  }

  createStreamingAssistantMessage(payload)
}

function appendTranscriptDelta(payload) {
  const messageId = payload.messageId

  if (!messageId) {
    return
  }

  const entry = state.assistantMessages.get(messageId) || createStreamingAssistantMessage(payload)
  const content = typeof payload.content === 'string' ? payload.content : ''

  if (!content) {
    return
  }

  entry.text += content
  entry.textEl.textContent = entry.text
  entry.textEl.append(entry.cursor)
  scrollToBottom()
}

function completeTranscriptMessage(payload) {
  const entry = state.assistantMessages.get(payload.messageId)

  if (!entry) {
    return
  }

  entry.message.classList.add('completed')
  entry.cursor.remove()

  if (payload.phase === 'final_answer' || entry.phase === 'final_answer') {
    state.finalized = true
  }
}

function createToolMessage(payload) {
  const content = createElement('div', 'tool-call-card running')
  const head = createElement('div', 'tool-call-head')
  const title = createElement('h2', '', payload.label || payload.name || '工具调用')
  const status = createElement('span', 'mini-badge running', '运行中')
  const name = createElement('p', 'message-kicker', payload.name || 'tool')
  const input = createElement('p', 'tool-call-input', payload.inputSummary || '')
  const output = createElement('p', 'tool-call-output', '')
  const details = createElement('details', 'command-output')
  const summary = createElement('summary', '', '查看工具调用详情')
  const pre = createElement('pre', '', payload.inputSummary || '等待工具输入...')

  head.append(title, status)
  details.append(summary, pre)
  content.append(name, head, input, output, details)

  const { message, bubble } = addMessage('assistant', content, { compact: true })
  const entry = {
    message,
    bubble,
    content,
    status,
    input,
    output,
    pre,
    inputText: payload.inputSummary || '',
    outputText: '',
  }

  state.toolMessages.set(payload.toolCallId, entry)
  return entry
}

function startToolCall(payload) {
  if (!payload.toolCallId || state.toolMessages.has(payload.toolCallId)) {
    return
  }

  createToolMessage(payload)
}

function appendToolCallDelta(payload) {
  if (!payload.toolCallId) {
    return
  }

  const entry = state.toolMessages.get(payload.toolCallId) || createToolMessage(payload)
  const content = typeof payload.content === 'string' ? payload.content : ''

  if (!content || entry.inputText.includes(content)) {
    return
  }

  entry.inputText = [entry.inputText, content].filter(Boolean).join('\n')
  entry.input.textContent = entry.inputText
  entry.pre.textContent = entry.inputText
  scrollToBottom()
}

function appendToolOutputDelta(payload) {
  if (!payload.toolCallId) {
    return
  }

  const entry = state.toolMessages.get(payload.toolCallId) || createToolMessage(payload)
  const content = typeof payload.content === 'string' ? payload.content : ''

  if (!content) {
    return
  }

  entry.outputText += content
  entry.output.textContent = entry.outputText.slice(0, 500)
  entry.pre.textContent = [entry.inputText, entry.outputText].filter(Boolean).join('\n\n')
  scrollToBottom()
}

function completeToolCall(payload) {
  const entry = state.toolMessages.get(payload.toolCallId) || createToolMessage(payload)
  const failed = payload.status === 'failed' || Boolean(payload.errorSummary)
  const outputSummary = payload.outputSummary || payload.errorSummary || ''

  entry.content.className = `tool-call-card ${failed ? 'failed' : 'completed'}`
  entry.status.className = `mini-badge ${failed ? 'failed' : 'completed'}`
  entry.status.textContent = failed ? '失败' : '完成'
  entry.output.textContent = outputSummary
  entry.pre.textContent = [entry.inputText, entry.outputText, outputSummary].filter(Boolean).join('\n\n')
  scrollToBottom()
}

function applyTranscriptEvent(event) {
  const payload = event.payload || {}

  if (event.type === 'assistant.message.started') {
    state.hasTranscriptEvents = true
    startTranscriptMessage(payload)
    return true
  }

  if (event.type === 'assistant.message.delta') {
    state.hasTranscriptEvents = true
    appendTranscriptDelta(payload)
    return true
  }

  if (event.type === 'assistant.message.completed') {
    state.hasTranscriptEvents = true
    completeTranscriptMessage(payload)
    return true
  }

  if (event.type === 'tool.call.started') {
    state.hasTranscriptEvents = true
    startToolCall(payload)
    return true
  }

  if (event.type === 'tool.call.delta') {
    state.hasTranscriptEvents = true
    appendToolCallDelta(payload)
    return true
  }

  if (event.type === 'tool.output.delta') {
    state.hasTranscriptEvents = true
    appendToolOutputDelta(payload)
    return true
  }

  if (event.type === 'tool.call.completed' || event.type === 'tool.call.failed') {
    state.hasTranscriptEvents = true
    completeToolCall(payload)
    return true
  }

  if (event.type === 'artifact.created') {
    state.hasTranscriptEvents = true
    addMessage(
      'assistant',
      createAssistantContent({
        kicker: '产物',
        title: payload.title || '已生成产物',
        body: payload.url || '',
        status: 'completed',
      }),
      { compact: true }
    )
    return true
  }

  return false
}

function createAssistantContent({ kicker, title, body, status = '', meta = '' }) {
  const content = createElement('div', 'assistant-content')

  if (kicker) {
    content.append(createElement('p', 'message-kicker', kicker))
  }

  if (title) {
    content.append(createElement('h2', '', title))
  }

  if (body) {
    content.append(createElement('p', '', body))
  }

  if (meta || status) {
    const metaRow = createElement('div', 'meta-row')

    if (status) {
      metaRow.append(createElement('span', `mini-badge ${status}`, getStatusLabel(status)))
    }

    if (meta) {
      metaRow.append(createElement('span', 'meta-text', meta))
    }

    content.append(metaRow)
  }

  return content
}

function getStatusLabel(status) {
  const labels = {
    running: '执行中',
    completed: '完成',
    failed: '失败',
    timed_out: '超时',
    succeeded: '成功',
    queued: '排队中',
  }

  return labels[status] || status
}

function appendKeyValues(container, rows) {
  const list = createElement('dl', 'kv-list')

  for (const [label, value] of rows) {
    if (value === null || value === undefined || value === '') {
      continue
    }

    const item = createElement('div', 'kv-item')
    item.append(createElement('dt', '', label), createElement('dd', '', String(value)))
    list.append(item)
  }

  if (list.childElementCount > 0) {
    container.append(list)
  }
}

function appendList(container, label, values) {
  const cleanValues = Array.isArray(values)
    ? values.map((value) => String(value ?? '').trim()).filter(Boolean).slice(0, 8)
    : []

  if (cleanValues.length === 0) {
    return
  }

  const block = createElement('div', 'inline-list-block')
  block.append(createElement('p', 'section-label', label))

  const list = createElement('ul', 'inline-list')

  for (const value of cleanValues) {
    list.append(createElement('li', '', value))
  }

  block.append(list)
  container.append(block)
}

function resetRunState({ clear = false } = {}) {
  state.taskId = null
  state.finalized = false

  if (state.socket) {
    state.socket.close()
  }

  clearInterval(state.pollTimer)
  state.pollTimer = null
  state.seenEvents.clear()
  state.hasTranscriptEvents = false
  state.assistantMessages.clear()
  state.toolMessages.clear()
  state.stepMessages.clear()
  state.commandMessages.clear()
  resetArtifactPanel()
  state.resultKeys.clear()
  state.metrics = {
    commandTotal: 0,
    commandDone: 0,
    itemCount: 0,
    errorCount: 0,
  }

  if (clear) {
    clearMessages()
    setCurrentTask()
  }
}

function stepKey(payload) {
  return `${payload.node || 'node'}:${payload.attempt ?? 'na'}`
}

function upsertStep(payload, status) {
  const key = stepKey(payload)
  const label = NODE_LABELS[payload.node] || payload.node || '执行节点'
  let entry = state.stepMessages.get(key)

  if (!entry) {
    const content = createAssistantContent({
      kicker: 'Agent 步骤',
      title: label,
      body: payload.phase ? `进入 ${payload.phase} 阶段。` : '开始执行。',
      status,
      meta: payload.attempt ? `第 ${payload.attempt} 次尝试` : '',
    })
    const { message, bubble } = addMessage('assistant', content, { compact: true })

    entry = { message, bubble, content }
    state.stepMessages.set(key, entry)
  }

  renderStep(entry.content, payload, status)
}

function renderStep(content, payload, status) {
  const label = NODE_LABELS[payload.node] || payload.node || '执行节点'
  const summary = payload.summary || {}

  content.innerHTML = ''
  content.append(createElement('p', 'message-kicker', 'Agent 步骤'))
  content.append(createElement('h2', '', status === 'running' ? label : `${label}${status === 'failed' ? '失败' : '完成'}`))

  const body = status === 'running'
    ? `正在处理 ${payload.phase || '当前'} 阶段。`
    : buildNodeNarrative(payload)

  content.append(createElement('p', '', body))
  appendKeyValues(content, [
    ['状态', getStatusLabel(status)],
    ['阶段', payload.phase],
    ['尝试', payload.attempt ? `第 ${payload.attempt} 次` : null],
    ['耗时', Number.isFinite(payload.durationMs) ? formatDuration(payload.durationMs) : null],
    ['决策', summary.decision],
    ['分数', summary.score ?? summary.satisfactionScore],
    ['下一步', summary.nextAction],
    ['命令数', summary.commandCount],
    ['候选数', summary.candidateCount],
    ['有效条目', summary.itemCount],
    ['Wiki 页面', summary.pageCount],
  ])
  appendList(content, '关键词', summary.keywords)
  appendList(content, '数据源', summary.sourceKeys)
  appendList(content, '问题或重试建议', [
    ...(summary.problems || []),
    ...(summary.keywordAdvice || []),
    ...(summary.sourceAdvice || []),
    ...(summary.missingAspects || []),
    summary.retryReason,
  ])
  scrollToBottom()
}

function buildNodeNarrative(payload) {
  const summary = payload.summary || {}

  if (payload.node === 'planner') {
    return `计划聚焦在「${summary.focusTopic || '当前问题'}」，并生成了可执行关键词和数据源。`
  }

  if (payload.node === 'evaluator') {
    return summary.decision === 'accept'
      ? '计划评估通过，可以进入搜索执行。'
      : '计划评估发现可优化点，Agent 会按反馈继续调整或带着降级标记执行。'
  }

  if (payload.node === 'buildDiscoveryCommands' || payload.node === 'buildDetailCommands') {
    return `已生成 ${summary.commandCount ?? 0} 条工具命令，接下来逐条执行并记录结果。`
  }

  if (payload.node === 'runDiscovery') {
    return `搜索发现阶段完成，沉淀 ${summary.candidateCount ?? 0} 个候选结果。`
  }

  if (payload.node === 'runDetail') {
    return `详情抓取阶段完成，当前保留 ${summary.itemCount ?? 0} 条有效证据。`
  }

  if (payload.node === 'resultValidator') {
    return summary.decision === 'accept'
      ? '结果校验通过，资料足以支撑最终报告。'
      : '结果校验发现覆盖缺口，Agent 已记录缺口和重试建议。'
  }

  if (payload.node === 'compileWiki') {
    return `报告生成完成，共产出 ${summary.pageCount ?? 0} 个 Wiki 页面。`
  }

  return payload.errorMessage || payload.phase || payload.status || '步骤完成。'
}

function normalizeCommandKey(payload) {
  return payload.commandId || `${payload.phase}:${payload.sourceKey}:${payload.keyword || payload.targetRef || ''}`
}

function upsertCommand(payload, status) {
  const key = normalizeCommandKey(payload)
  let entry = state.commandMessages.get(key)

  if (!entry) {
    const content = createElement('div', 'command-content')
    const { message, bubble } = addMessage('assistant', content, { compact: true })

    entry = {
      message,
      bubble,
      content,
      outputPre: null,
      loadButton: null,
      loaded: false,
    }
    state.commandMessages.set(key, entry)
  }

  renderCommand(entry, payload, status)
}

function renderCommand(entry, payload, status) {
  const statusLabel = payload.status || status
  const failed = statusLabel === 'failed' || payload.exitCode > 0
  const argv = Array.isArray(payload.argv) && payload.argv.length > 0 ? payload.argv.join(' ') : ''
  const output = [payload.stdoutPreview, payload.stderrPreview].filter(Boolean).join('\n\n')

  entry.content.innerHTML = ''
  entry.content.append(createElement('p', 'message-kicker', '工具调用'))
  entry.content.append(
    createElement(
      'h2',
      '',
      `${payload.phase || 'command'} · ${payload.sourceKey || payload.source || 'unknown'}`
    )
  )
  entry.content.append(
    createElement(
      'p',
      '',
      payload.keyword
        ? `执行搜索关键词：「${payload.keyword}」。`
        : payload.targetRef
          ? `抓取目标：${payload.targetRef}`
          : '执行系统生成的工具命令。'
    )
  )
  appendKeyValues(entry.content, [
    ['状态', failed ? '失败' : getStatusLabel(statusLabel)],
    ['耗时', Number.isFinite(payload.durationMs) ? formatDuration(payload.durationMs) : null],
    ['退出码', Number.isInteger(payload.exitCode) ? payload.exitCode : null],
    ['时间', formatTime(payload.finishedAt || payload.startedAt || new Date().toISOString())],
  ])

  const details = createElement('details', 'command-output')
  const summary = createElement('summary', '', failed ? '查看命令和错误输出' : '查看命令和输出摘要')
  const pre = createElement('pre', '', [argv ? `$ ${argv}` : '', output].filter(Boolean).join('\n\n') || '等待命令输出...')

  entry.outputPre = pre
  details.append(summary, pre)

  if (payload.commandId && state.taskId && statusLabel !== 'queued') {
    const loadButton = createElement('button', 'text-button', entry.loaded ? '已加载完整输出' : '加载完整 stdout/stderr')

    loadButton.type = 'button'
    loadButton.disabled = entry.loaded
    loadButton.addEventListener('click', () => loadFullCommand(payload.commandId, entry))
    entry.loadButton = loadButton
    details.append(loadButton)
  }

  entry.content.append(details)
  scrollToBottom()
}

async function loadFullCommand(commandId, entry) {
  if (!state.taskId || !commandId || !entry?.outputPre) {
    return
  }

  if (entry.loadButton) {
    entry.loadButton.disabled = true
    entry.loadButton.textContent = '加载中...'
  }

  const response = await fetch(
    `/api/search/${encodeURIComponent(state.taskId)}/commands/${encodeURIComponent(commandId)}`
  )

  if (!response.ok) {
    if (entry.loadButton) {
      entry.loadButton.disabled = false
      entry.loadButton.textContent = '稍后重试加载完整输出'
    }
    entry.outputPre.textContent = `${entry.outputPre.textContent}\n\n完整输出尚未落盘，阶段完成后可重试。`
    return
  }

  const command = await response.json()
  const argv = Array.isArray(command.argv) && command.argv.length > 0 ? `$ ${command.argv.join(' ')}` : ''
  const stdout = command.stdout ? `stdout:\n${command.stdout}` : 'stdout:'
  const stderr = command.stderr ? `stderr:\n${command.stderr}` : 'stderr:'

  entry.outputPre.textContent = [argv, stdout, stderr].filter(Boolean).join('\n\n')
  entry.loaded = true

  if (entry.loadButton) {
    entry.loadButton.textContent = '已加载完整输出'
    entry.loadButton.disabled = true
  }
}

function addResult(item) {
  const key = item.itemId || item.url || `${item.sourceKey}:${item.title}`

  if (state.resultKeys.has(key)) {
    return
  }

  state.resultKeys.add(key)
  state.metrics.itemCount += 1

  const content = createAssistantContent({
    kicker: '有效证据',
    title: item.title || '未命名结果',
    body: `${item.source || 'unknown'} · ${item.sourceKey || 'unknown'} · ${item.detailStatus || '已抓取'}`,
    status: 'completed',
  })

  appendKeyValues(content, [
    ['质量分', Number.isFinite(item.score) ? item.score : null],
    ['命中关键词', Array.isArray(item.matchedKeywords) ? item.matchedKeywords.join('、') : null],
  ])

  if (item.url) {
    const link = createElement('a', 'source-link', '打开来源')

    link.href = item.url
    link.target = '_blank'
    link.rel = 'noreferrer'
    content.append(link)
  }

  addMessage('assistant', content, { compact: true })
}

function resetArtifactPanel() {
  state.artifactView = 'list'
  state.artifactGroups = []
  state.selectedArtifact = null
  state.artifactDetailCache.clear()
  state.artifactLoadingUrl = null
  state.artifactError = null
  renderArtifactList()
}

function setArtifactPanelTitle(title, showBack = false) {
  artifactPanelTitle.textContent = title
  artifactBackButton.hidden = !showBack
}

function renderArtifactEmpty(title = '等待爬取结果', body = '任务完成后，这里会按平台展示可打开的 markdown 抓取详情。') {
  setArtifactPanelTitle('爬取数据', false)
  artifactContent.innerHTML = ''

  const empty = createElement('div', 'artifact-empty')
  empty.append(
    createElement('p', 'message-kicker', '暂无数据'),
    createElement('h2', '', title),
    createElement('p', '', body)
  )
  artifactContent.append(empty)
}

function renderArtifactList() {
  state.artifactView = 'list'
  state.selectedArtifact = null
  state.artifactError = null

  const itemCount = state.artifactGroups.reduce((total, group) => total + group.files.length, 0)

  if (itemCount === 0) {
    renderArtifactEmpty()
    return
  }

  setArtifactPanelTitle(`爬取数据 · ${itemCount} 条`, false)
  artifactContent.innerHTML = ''

  const list = createElement('div', 'artifact-list')

  for (const group of state.artifactGroups) {
    const groupEl = createElement('section', 'artifact-group')
    const head = createElement('div', 'artifact-group-head')

    head.append(
      createElement('h3', '', group.platform),
      createElement('span', 'mini-badge completed', `${group.files.length} 条`)
    )

    const rows = createElement('div', 'artifact-file-list')

    for (const file of group.files) {
      rows.append(createArtifactListButton(file))
    }

    groupEl.append(head, rows)
    list.append(groupEl)
  }

  artifactContent.append(list)
}

function createArtifactListButton(file) {
  const button = createElement('button', 'artifact-list-item', '')
  const title = createElement('span', 'artifact-list-title', getArtifactTitle(file))
  const meta = createElement('span', 'artifact-list-meta', `${file.platform || 'unknown'} · markdown`)

  button.type = 'button'
  button.append(title, meta)
  button.addEventListener('click', () => {
    openArtifactDetail(file)
  })

  return button
}

function updateArtifactPanelFromTask(task) {
  if (!task?.taskId || task.taskId !== state.taskId) {
    return
  }

  state.artifactGroups = collectArtifactGroups(task.platforms)

  if (state.artifactView === 'detail' && state.selectedArtifact) {
    return
  }

  renderArtifactList()
}

function renderArtifactDetail(detail, file) {
  const sourceUrl = getArtifactSourceUrl(detail)

  state.artifactView = 'detail'
  setArtifactPanelTitle('爬取详情', true)
  artifactContent.innerHTML = ''

  const wrap = createElement('article', 'artifact-detail')
  wrap.append(createElement('p', 'message-kicker', file.platform || 'markdown'))
  wrap.append(createElement('h2', '', detail.title || getArtifactTitle(file)))

  appendKeyValues(wrap, [
    ['平台', detail.metadata['平台'] || file.platform],
    ['类型', detail.metadata['类型'] || file.fileType],
    ['作者', detail.metadata['作者']],
    ['发布时间', detail.metadata['发布时间']],
    ['详情状态', detail.metadata['详情状态']],
    ['URL', sourceUrl],
  ])

  if (sourceUrl) {
    const link = createElement('a', 'source-link', '打开来源')

    link.href = sourceUrl
    link.target = '_blank'
    link.rel = 'noreferrer'
    wrap.append(link)
  }

  const body = createElement('pre', 'artifact-detail-body', detail.body || detail.raw || '暂无详情内容。')
  wrap.append(body)
  artifactContent.append(wrap)
}

function renderArtifactLoading(file) {
  state.artifactView = 'detail'
  setArtifactPanelTitle('爬取详情', true)
  artifactContent.innerHTML = ''

  const loading = createElement('div', 'artifact-empty')
  loading.append(
    createElement('p', 'message-kicker', file.platform || 'markdown'),
    createElement('h2', '', getArtifactTitle(file)),
    createElement('p', '', '正在加载爬取详情...')
  )
  artifactContent.append(loading)
}

function renderArtifactError(file, error) {
  state.artifactView = 'detail'
  state.artifactError = error
  setArtifactPanelTitle('爬取详情', true)
  artifactContent.innerHTML = ''

  const wrap = createElement('div', 'artifact-empty failed')
  const retryButton = createElement('button', 'text-button', '重试加载详情')

  retryButton.type = 'button'
  retryButton.addEventListener('click', () => openArtifactDetail(file, { force: true }))
  wrap.append(
    createElement('p', 'message-kicker', '加载失败'),
    createElement('h2', '', getArtifactTitle(file)),
    createElement('p', '', `详情加载失败：${error?.message || '稍后重试'}`),
    retryButton
  )
  artifactContent.append(wrap)
}

async function openArtifactDetail(file, { force = false } = {}) {
  if (!file?.url) {
    return
  }

  state.selectedArtifact = file
  state.artifactLoadingUrl = file.url
  renderArtifactLoading(file)

  if (!force && state.artifactDetailCache.has(file.url)) {
    state.artifactLoadingUrl = null
    renderArtifactDetail(state.artifactDetailCache.get(file.url), file)
    return
  }

  try {
    const response = await fetch(file.url)

    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`)
    }

    const detail = parseArtifactMarkdown(await response.text(), getArtifactTitle(file))

    state.artifactDetailCache.set(file.url, detail)
    state.artifactLoadingUrl = null
    renderArtifactDetail(detail, file)
  } catch (error) {
    state.artifactLoadingUrl = null
    renderArtifactError(file, error)
  }
}

function addFinalAnswer(finalAnswer) {
  if (!finalAnswer || state.finalized) {
    return
  }

  state.finalized = true
  const content = createAssistantContent({
    kicker: '最终回答',
    title: '调研结果已返回',
    body: finalAnswer.summary,
    status: finalAnswer.status === 'failed' ? 'failed' : 'completed',
  })

  const metrics = finalAnswer.metrics || {}
  appendKeyValues(content, [
    ['有效证据', metrics.itemCount],
    ['错误/重试', metrics.errorCount],
    ['Wiki 页面', metrics.wikiPageCount],
    ['满意度', metrics.satisfactionScore],
    ['覆盖率', metrics.coverageScore],
  ])

  const highlights = Array.isArray(finalAnswer.highlights) ? finalAnswer.highlights : []

  if (highlights.length > 0) {
    const highlightList = createElement('div', 'highlight-list')

    highlightList.append(createElement('p', 'section-label', '关键结论'))

    for (const highlight of highlights) {
      const item = createElement('section', 'highlight-item')
      const title = highlight.url ? createElement('a', '', highlight.title || '结论') : createElement('h3', '', highlight.title || '结论')

      if (highlight.url) {
        title.href = highlight.url
        title.target = '_blank'
        title.rel = 'noreferrer'
      }

      item.append(title, createElement('p', '', highlight.summary || ''))
      highlightList.append(item)
    }

    content.append(highlightList)
  }

  const links = Array.isArray(finalAnswer.links) ? finalAnswer.links : []

  if (links.length > 0) {
    const linkList = createElement('div', 'final-links')

    for (const entry of links) {
      const link = createElement('a', '', entry.label)

      link.href = entry.url
      link.target = '_blank'
      link.rel = 'noreferrer'
      linkList.append(link)
    }

    content.append(linkList)
  }

  addMessage('assistant', content)
}

async function fetchFinalAnswer() {
  if (!state.taskId || state.finalized || state.hasTranscriptEvents) {
    return
  }

  const response = await fetch(`/api/search/${encodeURIComponent(state.taskId)}/final-answer`)

  if (!response.ok) {
    return
  }

  addFinalAnswer(await response.json())
}

function applySnapshot(task) {
  if (!task) {
    return
  }

  if (task.taskId === state.taskId) {
    setCurrentTask(task.query || task.taskId)
  }

  resetRuntime(task.startedAt || task.createdAt)
  setConnectionStatus(task.status || '运行中', task.status === 'failed' ? 'failed' : 'running')
  state.metrics.itemCount = Array.isArray(task.items) ? task.items.length : task.itemCount || 0
  state.metrics.errorCount = task.errorCount || 0
  updateArtifactPanelFromTask(task)

  const isFinished = ['completed', 'completed_with_errors', 'failed'].includes(task.status)

  if (isFinished) {
    stopRuntime()
    setConnectionStatus(task.status === 'failed' ? '任务失败' : '任务完成', task.status === 'failed' ? 'failed' : '')
    setTimeout(() => {
      fetchFinalAnswer()
    }, 700)
  }
}

function applyTaskEvent(event) {
  const eventKey = `${event.sequence || event.eventId || event.type}:${event.type}`

  if (state.seenEvents.has(eventKey)) {
    return
  }

  state.seenEvents.add(eventKey)

  if (event.type === 'progress.updated') {
    return
  }

  if (applyTranscriptEvent(event)) {
    return
  }

  const payload = event.payload || {}

  if (state.hasTranscriptEvents) {
    applyLegacySideEffects(event, payload)
    return
  }

  if (event.type === 'task.started') {
    resetRuntime(payload.startedAt || event.createdAt)
    addMessage(
      'assistant',
      createAssistantContent({
        kicker: '任务开始',
        title: '收到调研任务',
        body: payload.query || '任务已进入 Agent 工作流。',
        status: 'running',
        meta: payload.requestId ? `requestId: ${payload.requestId}` : '',
      }),
      { compact: true }
    )
    return
  }

  if (event.type === 'node.started') {
    upsertStep(payload, 'running')
    return
  }

  if (event.type === 'node.completed') {
    upsertStep(payload, payload.status === 'failed' ? 'failed' : payload.status || 'completed')
    return
  }

  if (event.type === 'command.started') {
    state.metrics.commandTotal += 1
    upsertCommand(payload, 'queued')
    return
  }

  if (event.type === 'command.completed') {
    state.metrics.commandDone += 1

    if (payload.status === 'failed') {
      state.metrics.errorCount += 1
    }

    upsertCommand(payload, payload.status || 'completed')
    return
  }

  if (event.type === 'item.accepted') {
    addResult(payload)
    return
  }

  if (event.type === 'wiki.completed') {
    addMessage(
      'assistant',
      createAssistantContent({
        kicker: '报告生成',
        title: 'Wiki 报告已生成',
        body: `生成 ${payload.pageCount || 0} 个页面，最终回答会在任务结束后返回。右侧会同步展示可查看的爬取数据。`,
        status: 'completed',
      }),
      { compact: true }
    )
    fetchTaskDetail()
    return
  }

  if (event.type === 'task.completed' || event.type === 'task.failed') {
    const failed = event.type === 'task.failed' || payload.finalStatus === 'failed'

    stopRuntime()
    setConnectionStatus(failed ? '任务失败' : '任务完成', failed ? 'failed' : '')
    state.metrics.errorCount = payload.errorCount ?? state.metrics.errorCount
    state.metrics.itemCount = payload.itemCount ?? state.metrics.itemCount
    addMessage(
      'assistant',
      createAssistantContent({
        kicker: '任务结束',
        title: failed ? '任务失败' : '任务完成',
        body: `有效证据 ${state.metrics.itemCount} 条，错误/重试 ${state.metrics.errorCount} 个。`,
        status: failed ? 'failed' : 'completed',
      }),
      { compact: true }
    )
    fetchTaskDetail()
    fetchFinalAnswer()
  }
}

function applyLegacySideEffects(event, payload) {
  if (event.type === 'task.started') {
    resetRuntime(payload.startedAt || event.createdAt)
    return
  }

  if (event.type === 'command.started') {
    state.metrics.commandTotal += 1
    return
  }

  if (event.type === 'command.completed') {
    state.metrics.commandDone += 1

    if (payload.status === 'failed') {
      state.metrics.errorCount += 1
    }

    return
  }

  if (event.type === 'item.accepted') {
    const key = payload.itemId || payload.url || `${payload.sourceKey}:${payload.title}`

    if (!state.resultKeys.has(key)) {
      state.resultKeys.add(key)
      state.metrics.itemCount += 1
    }

    return
  }

  if (event.type === 'wiki.completed') {
    fetchTaskDetail()
    return
  }

  if (event.type === 'task.completed' || event.type === 'task.failed') {
    const failed = event.type === 'task.failed' || payload.finalStatus === 'failed'

    stopRuntime()
    setConnectionStatus(failed ? '任务失败' : '任务完成', failed ? 'failed' : '')
    state.metrics.errorCount = payload.errorCount ?? state.metrics.errorCount
    state.metrics.itemCount = payload.itemCount ?? state.metrics.itemCount
    fetchTaskDetail()
  }
}

async function fetchTaskDetail() {
  if (!state.taskId) {
    return
  }

  const response = await fetch(`/api/search/${encodeURIComponent(state.taskId)}/detail`)

  if (!response.ok) {
    return
  }

  applySnapshot(await response.json())
}

function connectWebSocket(taskId) {
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:'
  const socket = new WebSocket(`${protocol}//${window.location.host}/api/search/${encodeURIComponent(taskId)}/events`)

  state.socket = socket
  setConnectionStatus('连接中', 'running')

  socket.addEventListener('message', (event) => {
    const message = JSON.parse(event.data)

    if (message.type === 'snapshot') {
      applySnapshot(message.payload)
      return
    }

    if (message.type === 'event') {
      applyTaskEvent(message.payload)
      return
    }

    if (message.type === 'error') {
      setConnectionStatus(message.payload?.message || '连接失败', 'failed')
    }
  })

  socket.addEventListener('open', () => {
    setConnectionStatus('实时连接', 'running')
  })

  socket.addEventListener('close', () => {
    if (!state.taskId || state.finalized) {
      return
    }

    setConnectionStatus('轮询同步', 'running')
    startPolling()
  })
}

function startPolling() {
  clearInterval(state.pollTimer)
  state.pollTimer = setInterval(fetchTaskDetail, 3000)
}

async function startTask(query) {
  resetRunState({ clear: true })
  addUserMessage(query)
  setCurrentTask(query)
  setConnectionStatus('创建任务', 'running')

  const response = await fetch('/api/search', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ query }),
  })

  if (!response.ok) {
    setConnectionStatus('创建失败', 'failed')
    addMessage('assistant', '任务创建失败，请检查服务日志和环境变量。')
    return
  }

  const task = await response.json()

  state.taskId = task.taskId
  setCurrentTask(query)
  connectWebSocket(task.taskId)
}

async function openExistingTask(taskId) {
  resetRunState({ clear: true })
  state.taskId = taskId
  setCurrentTask(taskId)
  addUserMessage(`打开历史任务：${taskId}`)
  connectWebSocket(taskId)
}

async function loadRecentTasks() {
  recentTasksButton.disabled = true
  recentTasksButton.textContent = '读取中...'

  try {
    const response = await fetch('/api/search/tasks?limit=5')

    if (!response.ok) {
      throw new Error('RECENT_TASKS_FAILED')
    }

    const body = await response.json()
    const tasks = Array.isArray(body.tasks) ? body.tasks : []

    recentTasksPanel.innerHTML = ''

    if (tasks.length === 0) {
      recentTasksPanel.append(createElement('p', 'empty-hint', '还没有可回放的历史任务。'))
    }

    for (const task of tasks) {
      const button = createElement('button', 'recent-task', task.query || task.taskId)
      const meta = createElement(
        'span',
        '',
        `${task.status} · ${task.itemCount || 0} 条证据 · ${task.errorCount || 0} 个错误`
      )

      button.type = 'button'
      button.dataset.taskId = task.taskId
      button.classList.toggle('active', task.taskId === state.taskId)
      button.append(meta)
      button.addEventListener('click', () => {
        recentTasksPanel.hidden = true
        openExistingTask(task.taskId)
      })
      recentTasksPanel.append(button)
    }

    recentTasksPanel.hidden = false
  } catch {
    recentTasksPanel.innerHTML = ''
    recentTasksPanel.append(createElement('p', 'empty-hint', '最近任务读取失败。'))
    recentTasksPanel.hidden = false
  } finally {
    recentTasksButton.disabled = false
    recentTasksButton.textContent = '打开最近任务'
  }
}

searchForm.addEventListener('submit', (event) => {
  event.preventDefault()
  const query = queryInput.value.trim()

  if (!query) {
    queryInput.focus()
    return
  }

  queryInput.value = ''
  startTask(query)
})

historyForm.addEventListener('submit', (event) => {
  event.preventDefault()
  const taskId = taskIdInput.value.trim()

  if (!taskId) {
    taskIdInput.focus()
    return
  }

  taskIdInput.value = ''
  openExistingTask(taskId)
})

recentTasksButton.addEventListener('click', () => {
  if (!recentTasksPanel.hidden) {
    recentTasksPanel.hidden = true
    return
  }

  loadRecentTasks()
})

artifactBackButton.addEventListener('click', () => {
  renderArtifactList()
})

renderArtifactList()

for (const prompt of examplePrompts) {
  prompt.addEventListener('click', () => {
    queryInput.value = prompt.dataset.query || prompt.textContent.trim()
    queryInput.focus()
  })
}

document.querySelector('#agent-demo-root').dataset.ready = 'true'
