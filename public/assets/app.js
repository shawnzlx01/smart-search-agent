const messagesEl = document.querySelector('#messages')
const searchForm = document.querySelector('#searchForm')
const historyForm = document.querySelector('#historyForm')
const queryInput = document.querySelector('#queryInput')
const taskIdInput = document.querySelector('#taskIdInput')
const connectionStatus = document.querySelector('#connectionStatus')
const runtimeLabel = document.querySelector('#runtimeLabel')
const examplePrompts = document.querySelectorAll('.example-prompt')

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
  commandCards: new Map(),
  resultKeys: new Set(),
  dataSources: new Set(),
  metrics: {
    commandTotal: 0,
    commandDone: 0,
    itemCount: 0,
    dataSourceCount: 0,
    errorCount: 0,
  },
  run: null,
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

function scrollToBottom() {
  messagesEl.scrollTop = messagesEl.scrollHeight
}

function setConnectionStatus(label, mode = '') {
  connectionStatus.textContent = label
  connectionStatus.className = ['status-pill', mode].filter(Boolean).join(' ')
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

function addMessage(role, content) {
  const message = createElement('article', `message ${role}-message`)
  const avatar = createElement('div', 'avatar', role === 'user' ? '你' : 'AI')
  const bubble = createElement('div', 'bubble')

  if (typeof content === 'string') {
    const paragraph = createElement('p', '', content)
    bubble.append(paragraph)
  } else {
    bubble.append(content)
  }

  message.append(avatar, bubble)
  messagesEl.append(message)
  scrollToBottom()
  return bubble
}

function addUserMessage(text) {
  addMessage('user', text)
}

function buildRunPanel(task) {
  const container = createElement('div', 'run-panel')
  const kicker = createElement('p', 'message-kicker', `任务 ${task.taskId}`)
  const title = createElement('h2', '', task.query || '正在执行调研任务')
  const intro = createElement(
    'p',
    '',
    '我会持续把真实执行过程写入下面的时间线。命令输出默认收起，展开后可查看 stdout 和 stderr 预览。'
  )
  const metrics = createElement('div', 'metrics')
  const metricEls = {
    commandDone: createMetric('已完成命令', '0'),
    commandTotal: createMetric('命令总数', '0'),
    itemCount: createMetric('有效条目', '0'),
    dataSourceCount: createMetric('数据源', '0'),
    errorCount: createMetric('错误/重试', '0'),
  }
  const timelineSection = createSection('Agent 执行时间线')
  const timeline = createElement('ol', 'timeline')
  const commandSection = createSection('执行命令与输出')
  const commands = createElement('div', 'command-list')
  const commandHint = createElement('p', 'empty-hint', '命令开始执行后会显示在这里。')
  const resultSection = createSection('实时抓取结果')
  const results = createElement('div', 'result-list')
  const resultHint = createElement('p', 'empty-hint', '通过质量校验的内容会实时进入结果列表。')
  const linksSection = createSection('最终产物')
  const links = createElement('div', 'link-list')
  const linksHint = createElement('p', 'empty-hint', '报告生成完成后会显示 wiki 和平台文件链接。')

  metrics.append(
    metricEls.commandDone.element,
    metricEls.commandTotal.element,
    metricEls.itemCount.element,
    metricEls.dataSourceCount.element,
    metricEls.errorCount.element
  )
  timelineSection.append(timeline)
  commands.append(commandHint)
  commandSection.append(commands)
  results.append(resultHint)
  resultSection.append(results)
  links.append(linksHint)
  linksSection.append(links)
  container.append(kicker, title, intro, metrics, timelineSection, commandSection, resultSection, linksSection)

  const bubble = addMessage('assistant', container)
  state.run = {
    bubble,
    metricEls,
    timeline,
    commands,
    commandHint,
    results,
    resultHint,
    links,
    linksHint,
  }
}

function createMetric(label, value) {
  const element = createElement('div', 'metric')
  const labelEl = createElement('span', '', label)
  const valueEl = createElement('strong', '', value)

  element.append(labelEl, valueEl)
  return { element, valueEl }
}

function createSection(label) {
  const section = createElement('section', 'section')
  section.append(createElement('p', 'section-label', label))
  return section
}

function ensureRunPanel(task) {
  if (!state.run) {
    buildRunPanel(task)
  }
}

function resetRunState() {
  state.taskId = null

  if (state.socket) {
    state.socket.close()
  }

  clearInterval(state.pollTimer)
  state.pollTimer = null
  state.seenEvents.clear()
  state.commandCards.clear()
  state.resultKeys.clear()
  state.dataSources.clear()
  state.metrics = {
    commandTotal: 0,
    commandDone: 0,
    itemCount: 0,
    dataSourceCount: 0,
    errorCount: 0,
  }
  state.run = null
}

function updateMetrics() {
  if (!state.run) {
    return
  }

  state.run.metricEls.commandDone.valueEl.textContent = String(state.metrics.commandDone)
  state.run.metricEls.commandTotal.valueEl.textContent = String(state.metrics.commandTotal)
  state.run.metricEls.itemCount.valueEl.textContent = String(state.metrics.itemCount)
  state.run.metricEls.dataSourceCount.valueEl.textContent = String(state.metrics.dataSourceCount)
  state.run.metricEls.errorCount.valueEl.textContent = String(state.metrics.errorCount)
}

function addTimeline({ title, meta, status = 'running', time }) {
  if (!state.run) {
    return
  }

  const item = createElement('li', `timeline-item ${status}`)
  const dot = createElement('span', 'dot')
  const body = createElement('div')
  const titleEl = createElement('div', 'timeline-title', title)
  const metaEl = createElement('div', 'timeline-meta', meta || '')
  const timeEl = createElement('div', 'timeline-time', formatTime(time || new Date().toISOString()))

  body.append(titleEl, metaEl)
  item.append(dot, body, timeEl)
  state.run.timeline.append(item)
  scrollToBottom()
}

function normalizeCommandKey(payload) {
  return payload.commandId || `${payload.phase}:${payload.sourceKey}:${payload.keyword || payload.targetRef || ''}`
}

function upsertCommand(payload, status) {
  if (!state.run) {
    return
  }

  if (state.run.commandHint?.isConnected) {
    state.run.commandHint.remove()
  }

  const key = normalizeCommandKey(payload)
  let card = state.commandCards.get(key)

  if (!card) {
    card = createElement('article', 'command-card')
    state.commandCards.set(key, card)
    state.run.commands.prepend(card)
  }

  const statusLabel = payload.status || status
  const badgeClass = statusLabel === 'failed' || payload.exitCode > 0 ? 'badge failed' : 'badge'
  const argv = Array.isArray(payload.argv) && payload.argv.length > 0 ? payload.argv.join(' ') : ''
  const output = [payload.stdoutPreview, payload.stderrPreview].filter(Boolean).join('\n\n')

  card.innerHTML = ''
  const head = createElement('div', 'command-head')
  const titleWrap = createElement('div')
  const title = createElement(
    'div',
    'command-title',
    `${payload.phase || 'command'} · ${payload.sourceKey || payload.source || 'unknown'}`
  )
  const meta = createElement(
    'div',
    'command-meta',
    [
      payload.keyword ? `关键词：${payload.keyword}` : '',
      payload.targetRef ? `目标：${payload.targetRef}` : '',
      Number.isFinite(payload.durationMs) ? `耗时：${formatDuration(payload.durationMs)}` : '',
      Number.isInteger(payload.exitCode) ? `退出码：${payload.exitCode}` : '',
    ].filter(Boolean).join(' · ')
  )
  const badge = createElement('span', badgeClass, statusLabel || 'running')

  titleWrap.append(title, meta)
  head.append(titleWrap, badge)
  card.append(head)

  if (argv || output) {
    const details = createElement('details', 'command-output')
    const summary = createElement('summary', '', '展开查看命令和输出预览')
    const pre = createElement('pre', '', [argv ? `$ ${argv}` : '', output].filter(Boolean).join('\n\n'))

    details.append(summary, pre)
    card.append(details)
  }

  scrollToBottom()
}

function addResult(item, { countMetric = true } = {}) {
  if (!state.run) {
    return
  }

  const key = item.itemId || item.url || `${item.sourceKey}:${item.title}`

  if (state.resultKeys.has(key)) {
    return
  }

  state.resultKeys.add(key)

  if (state.run.resultHint?.isConnected) {
    state.run.resultHint.remove()
  }

  const card = createElement('article', 'result-card')
  const title = createElement('h3')
  const link = createElement('a')
  const meta = createElement(
    'div',
    'result-meta',
    `${item.source || 'unknown'} · ${item.sourceKey || 'unknown'} · ${item.detailStatus || '已抓取'}`
  )

  link.href = item.url || '#'
  link.target = '_blank'
  link.rel = 'noreferrer'
  link.textContent = item.title || '未命名结果'
  title.append(link)
  card.append(title, meta)
  state.run.results.prepend(card)

  if (countMetric) {
    state.metrics.itemCount += 1
  }

  if (item.source) {
    state.dataSources.add(item.source)
    state.metrics.dataSourceCount = state.dataSources.size
  }

  updateMetrics()
  scrollToBottom()
}

function updateLinks(task) {
  if (!state.run || !task) {
    return
  }

  const links = []

  if (task.wiki?.indexUrl) {
    links.push({ label: '打开 Wiki 总览', url: task.wiki.indexUrl })
  }

  if (task.wiki?.overviewUrl) {
    links.push({ label: '打开 Overview', url: task.wiki.overviewUrl })
  }

  for (const platform of task.platforms || []) {
    for (const file of platform.files || []) {
      links.push({ label: `${platform.platform} · ${file.name}`, url: file.url })
    }
  }

  if (links.length === 0) {
    return
  }

  if (state.run.linksHint?.isConnected) {
    state.run.linksHint.remove()
  }

  state.run.links.innerHTML = ''

  for (const entry of links) {
    const card = createElement('div', 'link-card')
    const link = createElement('a', '', entry.label)

    link.href = entry.url
    link.target = '_blank'
    link.rel = 'noreferrer'
    card.append(link)
    state.run.links.append(card)
  }
}

function applySnapshot(task) {
  ensureRunPanel(task)
  resetRuntime(task.startedAt || task.createdAt)
  setConnectionStatus(task.status || '运行中', task.status === 'failed' ? 'failed' : 'running')

  state.metrics.itemCount = Array.isArray(task.items) ? task.items.length : task.itemCount || 0
  state.metrics.errorCount = task.errorCount || 0
  state.dataSources = new Set((task.items || []).map((item) => item.source).filter(Boolean))
  state.metrics.dataSourceCount = state.dataSources.size
  updateMetrics()

  if (Array.isArray(task.items) && task.items.length > 0 && state.run.results.childElementCount <= 1) {
    for (const item of task.items) {
      addResult(item, { countMetric: false })
    }
  }

  updateLinks(task)
}

function applyTaskEvent(event) {
  const eventKey = `${event.sequence || event.eventId || event.type}:${event.type}`

  if (state.seenEvents.has(eventKey)) {
    return
  }

  state.seenEvents.add(eventKey)
  const payload = event.payload || {}

  if (event.type === 'task.started') {
    resetRuntime(payload.startedAt || event.createdAt)
    addTimeline({
      title: '收到调研任务',
      meta: payload.query || '任务已进入 Agent 工作流',
      status: 'running',
      time: event.createdAt,
    })
    return
  }

  if (event.type === 'node.started') {
    addTimeline({
      title: NODE_LABELS[payload.node] || payload.node || '执行节点',
      meta: payload.attempt ? `第 ${payload.attempt} 次尝试 · ${payload.phase}` : payload.phase,
      status: 'running',
      time: payload.startedAt || event.createdAt,
    })
    return
  }

  if (event.type === 'node.completed') {
    addTimeline({
      title: `${NODE_LABELS[payload.node] || payload.node || '执行节点'}完成`,
      meta: buildNodeSummary(payload),
      status: payload.status === 'failed' ? 'failed' : 'completed',
      time: payload.finishedAt || event.createdAt,
    })
    return
  }

  if (event.type === 'command.started') {
    state.metrics.commandTotal += 1
    updateMetrics()
    upsertCommand(payload, 'running')
    return
  }

  if (event.type === 'command.completed') {
    state.metrics.commandDone += 1
    if (payload.status === 'failed') {
      state.metrics.errorCount += 1
    }
    updateMetrics()
    upsertCommand(payload, payload.status)
    return
  }

  if (event.type === 'item.accepted') {
    addResult(payload)
    return
  }

  if (event.type === 'wiki.completed') {
    addTimeline({
      title: '调研报告已生成',
      meta: `生成 ${payload.pageCount || 0} 个 wiki 页面`,
      status: 'completed',
      time: event.createdAt,
    })
    fetchTaskDetail()
    return
  }

  if (event.type === 'task.completed' || event.type === 'task.failed') {
    const failed = event.type === 'task.failed' || payload.finalStatus === 'failed'
    setConnectionStatus(failed ? '任务失败' : '任务完成', failed ? 'failed' : '')
    state.metrics.errorCount = payload.errorCount ?? state.metrics.errorCount
    state.metrics.itemCount = payload.itemCount ?? state.metrics.itemCount
    updateMetrics()
    addTimeline({
      title: failed ? '任务结束：失败' : '任务结束：完成',
      meta: `有效条目 ${state.metrics.itemCount} · 错误/重试 ${state.metrics.errorCount}`,
      status: failed ? 'failed' : 'completed',
      time: event.createdAt,
    })
    fetchTaskDetail()
  }
}

function buildNodeSummary(payload) {
  const summary = payload.summary || {}
  const parts = [
    payload.durationMs !== null && payload.durationMs !== undefined ? `耗时 ${formatDuration(payload.durationMs)}` : '',
    summary.commandCount !== undefined ? `命令 ${summary.commandCount}` : '',
    summary.itemCount !== undefined ? `条目 ${summary.itemCount}` : '',
    summary.candidateCount !== undefined ? `候选 ${summary.candidateCount}` : '',
    summary.pageCount !== undefined ? `页面 ${summary.pageCount}` : '',
    summary.decision ? `决策 ${summary.decision}` : '',
  ].filter(Boolean)

  return parts.join(' · ') || payload.phase || payload.status || '完成'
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
    if (!state.taskId) {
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
  resetRunState()
  addUserMessage(query)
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
  buildRunPanel({
    taskId: task.taskId,
    query,
  })
  connectWebSocket(task.taskId)
}

async function openExistingTask(taskId) {
  resetRunState()
  state.taskId = taskId
  addUserMessage(`打开历史任务：${taskId}`)
  buildRunPanel({
    taskId,
    query: '正在读取历史任务',
  })
  connectWebSocket(taskId)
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

for (const prompt of examplePrompts) {
  prompt.addEventListener('click', () => {
    queryInput.value = prompt.dataset.query || prompt.textContent.trim()
    queryInput.focus()
  })
}

document.querySelector('#agent-demo-root').dataset.ready = 'true'
