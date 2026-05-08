import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { dirname, extname, join, sep } from 'node:path'
import { sanitizeFileSegment, sanitizeTitleFileSegment } from './file-name.js'
import { hasPrimaryWikiContent, pickPrimaryWikiContent } from './wiki-content.js'

const DEFAULT_PROGRESS = {
  phase: 'queued',
  discoveryTotal: 0,
  discoveryDone: 0,
  detailTotal: 0,
  detailDone: 0,
  itemCount: 0,
}

const DEFAULT_PUBLIC_BASE_URL = 'http://127.0.0.1:3000'
const DEFAULT_PUBLIC_TASKS_PATH = '/data/tasks'
const TASK_DIAGNOSTIC_ARTIFACTS = new Set(['evidence-package', 'rejected-items', 'score'])

function cloneProgress(progress = {}) {
  return {
    ...DEFAULT_PROGRESS,
    ...progress,
  }
}

function cloneDiagnostics(diagnostics = {}) {
  return {
    rejectedItems: Array.isArray(diagnostics.rejectedItems) ? diagnostics.rejectedItems : [],
    evidencePackage: diagnostics.evidencePackage ?? null,
    score: diagnostics.score ?? null,
  }
}

function createTaskRecord({ taskId, query, requestId, now }) {
  return {
    taskId,
    query,
    status: 'queued',
    createdAt: now,
    updatedAt: now,
    startedAt: null,
    finishedAt: null,
    requestId,
    retryCount: 0,
    maxRetryCount: 2,
    plannerAttempts: [],
    evaluationAttempts: [],
    resultValidationAttempts: [],
    activePlan: null,
    discoveryCommands: [],
    detailCommands: [],
    progress: cloneProgress(),
    nodeHistory: [],
    traceEvents: [],
    activeNode: null,
    lastEventAt: now,
    dataReadyAt: null,
    reportStatus: 'pending',
    itemIndex: [],
    rejectedItemCount: 0,
    diagnostics: cloneDiagnostics(),
    errors: [],
  }
}

function buildPlanSummary(taskRecord) {
  if (!taskRecord.activePlan) {
    return null
  }

  return {
    focusTopic: taskRecord.activePlan.focusTopic ?? null,
    keywords: Array.isArray(taskRecord.activePlan.keywords) ? taskRecord.activePlan.keywords : [],
    sources: Array.isArray(taskRecord.activePlan.sourcePlans)
      ? taskRecord.activePlan.sourcePlans.map((sourcePlan) => sourcePlan.sourceKey)
      : [],
  }
}

async function readJson(path) {
  const text = await readFile(path, 'utf8')
  return JSON.parse(text)
}

async function writeJson(path, value) {
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, JSON.stringify(value, null, 2))
}

async function writeText(path, value) {
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, value)
}

async function readJsonIfExists(path) {
  try {
    return await readJson(path)
  } catch (error) {
    if (error.code === 'ENOENT') {
      return null
    }

    throw error
  }
}

function normalizePlatformName(value) {
  return sanitizeFileSegment(value, 'unknown')
}

function normalizeDedupeUrl(value) {
  const rawValue = String(value ?? '').trim()

  if (!rawValue) {
    return ''
  }

  try {
    const url = new URL(rawValue)

    url.hash = ''
    url.hostname = url.hostname.toLowerCase()

    if (url.pathname.length > 1) {
      url.pathname = url.pathname.replace(/\/+$/g, '')
    }

    return url.toString()
  } catch {
    return rawValue.replace(/#.*$/g, '').replace(/\/+$/g, '')
  }
}

function dedupeItems(items) {
  const seenKeys = new Set()
  const dedupedItems = []

  for (const item of Array.isArray(items) ? items : []) {
    const url = normalizeDedupeUrl(item?.url)
    const key = url || item?.itemId || `${item?.sourceKey ?? ''}:${item?.title ?? ''}`

    if (!key || seenKeys.has(key)) {
      continue
    }

    seenKeys.add(key)
    dedupedItems.push(item)
  }

  return dedupedItems
}

function setDiagnosticArtifact(taskRecord, name, value) {
  taskRecord.diagnostics = cloneDiagnostics(taskRecord.diagnostics)

  if (name === 'rejected-items') {
    const entries = Array.isArray(value) ? value : []

    taskRecord.diagnostics.rejectedItems = entries
    taskRecord.rejectedItemCount = entries.length
    return
  }

  if (name === 'evidence-package') {
    taskRecord.diagnostics.evidencePackage = value ?? null
    return
  }

  if (name === 'score') {
    taskRecord.diagnostics.score = value ?? null
  }
}

function normalizePublicBaseUrl(value) {
  const normalized = String(value ?? '').trim().replace(/\/+$/g, '')

  return normalized || DEFAULT_PUBLIC_BASE_URL
}

function normalizePublicTasksPath(value) {
  const normalized = String(value ?? '').trim().replace(/\/+$/g, '')

  if (!normalized) {
    return DEFAULT_PUBLIC_TASKS_PATH
  }

  return normalized.startsWith('/') ? normalized : `/${normalized}`
}

function encodeUrlPath(path) {
  return String(path ?? '')
    .split('/')
    .filter(Boolean)
    .map((segment) => encodeURIComponent(segment))
    .join('/')
}

function pickMarkdownContent(item) {
  return pickPrimaryWikiContent(item) || '暂无正文内容'
}

function normalizeTitleKey(value) {
  return String(value ?? '')
    .trim()
    .replace(/\.md$/i, '')
    .replace(/\s+/g, ' ')
    .toLocaleLowerCase()
}

function renderItemMarkdown(item) {
  const title = item.title?.trim() || 'Untitled'
  const author = item.author?.trim() || '未知'
  const publishedAt = item.publishedAt?.trim() || '未知'
  const url = item.url?.trim() || '未知'
  const contentType = item.contentType?.trim() || 'unknown'
  const detailStatus = item.detailStatus?.trim() || 'missing'
  const content = pickMarkdownContent(item)

  return [
    `# ${title}`,
    '',
    `- 平台: ${item.source}`,
    `- 类型: ${contentType}`,
    `- 作者: ${author}`,
    `- 发布时间: ${publishedAt}`,
    `- URL: ${url}`,
    `- 详情状态: ${detailStatus}`,
    '',
    '## 内容',
    '',
    content,
    '',
  ].join('\n')
}

function parseItemMarkdownMetadata(markdown) {
  const lines = String(markdown ?? '').replace(/\r\n/g, '\n').split('\n')
  const contentHeadingIndex = lines.findIndex((line) => /^##\s*内容\s*$/.test(line.trim()))
  const metadataLines = contentHeadingIndex >= 0 ? lines.slice(0, contentHeadingIndex) : lines
  const titleLine = metadataLines.find((line) => /^#\s+/.test(line))
  const metadata = {}

  for (const line of metadataLines) {
    const match = line.match(/^- ([^:：]+)[:：]\s*(.*)$/)

    if (match) {
      metadata[match[1].trim()] = match[2].trim()
    }
  }

  return {
    title: titleLine?.replace(/^#\s+/, '').trim() ?? '',
    url: metadata.URL ?? metadata.url ?? '',
  }
}

export function createTaskStore({
  dataDir,
  publicBaseUrl = DEFAULT_PUBLIC_BASE_URL,
  publicTasksPath = DEFAULT_PUBLIC_TASKS_PATH,
  now = () => new Date().toISOString(),
  generateTaskId = () => `task_${Date.now()}_${crypto.randomUUID().slice(0, 8)}`,
} = {}) {
  if (!dataDir) {
    throw new Error('TASK_STORE_DATA_DIR_REQUIRED')
  }

  const normalizedPublicBaseUrl = normalizePublicBaseUrl(publicBaseUrl)
  const normalizedPublicTasksPath = normalizePublicTasksPath(publicTasksPath)

  function getTasksDir() {
    return join(dataDir, 'tasks')
  }

  function getTaskDir(taskId) {
    return join(getTasksDir(), taskId)
  }

  function getTaskPath(taskId) {
    return join(getTaskDir(taskId), 'task.json')
  }

  function getPlatformDir(taskId, source) {
    return join(getTaskDir(taskId), normalizePlatformName(source))
  }

  function getPlatformPhasePath(taskId, source, phase) {
    return join(getPlatformDir(taskId, source), `${phase}.json`)
  }

  function getWikiDir(taskId) {
    return join(getTaskDir(taskId), 'wiki')
  }

  function getWikiPath(taskId, relativePath) {
    return join(getWikiDir(taskId), relativePath)
  }

  function getRunDir(taskId) {
    return join(getTaskDir(taskId), 'run')
  }

  function getRunArtifactPath(taskId, fileName) {
    return join(getRunDir(taskId), fileName)
  }

  function buildPublicUrl(taskId, relativePath) {
    const encodedTaskId = encodeURIComponent(taskId)
    const encodedRelativePath = encodeUrlPath(relativePath)
    const suffix = encodedRelativePath ? `/${encodedRelativePath}` : ''

    return `${normalizedPublicBaseUrl}${normalizedPublicTasksPath}/${encodedTaskId}${suffix}`
  }

  async function ensureTaskDirectory(taskId) {
    await mkdir(getTaskDir(taskId), { recursive: true })
  }

  async function getExistingMarkdownNames(taskId, source) {
    try {
      const entries = await readdir(getPlatformDir(taskId, source))
      return new Set(entries.filter((entry) => entry.endsWith('.md')))
    } catch (error) {
      if (error.code === 'ENOENT') {
        return new Set()
      }

      throw error
    }
  }

  function buildUniqueMarkdownName(usedNames, title) {
    const baseName = sanitizeTitleFileSegment(title, 'untitled')
    const initialName = `${baseName}.md`

    if (!usedNames.has(initialName)) {
      usedNames.add(initialName)
      return initialName
    }

    let suffix = 2

    while (true) {
      const candidateName = `${baseName}-${suffix}.md`

      if (!usedNames.has(candidateName)) {
        usedNames.add(candidateName)
        return candidateName
      }

      suffix += 1
    }
  }

  async function createTask({ query, requestId }) {
    const taskId = generateTaskId()
    const timestamp = now()
    const taskRecord = createTaskRecord({ taskId, query, requestId, now: timestamp })

    await ensureTaskDirectory(taskId)
    await writeJson(getTaskPath(taskId), taskRecord)

    return taskRecord
  }

  async function getTask(taskId) {
    try {
      const taskRecord = await readJson(getTaskPath(taskId))
      taskRecord.progress = cloneProgress(taskRecord.progress)
      taskRecord.nodeHistory = Array.isArray(taskRecord.nodeHistory) ? taskRecord.nodeHistory : []
      taskRecord.traceEvents = Array.isArray(taskRecord.traceEvents) ? taskRecord.traceEvents : []
      taskRecord.resultValidationAttempts = Array.isArray(taskRecord.resultValidationAttempts)
        ? taskRecord.resultValidationAttempts
        : []
      taskRecord.activeNode = taskRecord.activeNode ?? null
      taskRecord.lastEventAt = taskRecord.lastEventAt ?? taskRecord.updatedAt ?? taskRecord.createdAt ?? null
      taskRecord.dataReadyAt = taskRecord.dataReadyAt ?? null
      taskRecord.reportStatus = taskRecord.reportStatus ?? 'pending'
      taskRecord.itemIndex = Array.isArray(taskRecord.itemIndex) ? taskRecord.itemIndex : []
      taskRecord.rejectedItemCount = Number.isInteger(taskRecord.rejectedItemCount)
        ? taskRecord.rejectedItemCount
        : 0
      taskRecord.diagnostics = cloneDiagnostics(taskRecord.diagnostics)
      taskRecord.errors = Array.isArray(taskRecord.errors) ? taskRecord.errors : []

      return taskRecord
    } catch (error) {
      if (error.code === 'ENOENT') {
        return null
      }

      throw error
    }
  }

  async function updateTask(taskId, update) {
    const taskRecord = await getTask(taskId)

    if (!taskRecord) {
      return null
    }

    const nextTaskRecord =
      typeof update === 'function'
        ? update(structuredClone(taskRecord))
        : {
            ...taskRecord,
            ...update,
          }

    nextTaskRecord.updatedAt = now()
    nextTaskRecord.progress = cloneProgress(nextTaskRecord.progress)
    nextTaskRecord.nodeHistory = Array.isArray(nextTaskRecord.nodeHistory)
      ? nextTaskRecord.nodeHistory
      : []
    nextTaskRecord.traceEvents = Array.isArray(nextTaskRecord.traceEvents)
      ? nextTaskRecord.traceEvents
      : []
    nextTaskRecord.resultValidationAttempts = Array.isArray(nextTaskRecord.resultValidationAttempts)
      ? nextTaskRecord.resultValidationAttempts
      : []
    nextTaskRecord.activeNode = nextTaskRecord.activeNode ?? null
    nextTaskRecord.lastEventAt =
      nextTaskRecord.lastEventAt ?? nextTaskRecord.updatedAt ?? nextTaskRecord.createdAt ?? null
    nextTaskRecord.dataReadyAt = nextTaskRecord.dataReadyAt ?? null
    nextTaskRecord.reportStatus = nextTaskRecord.reportStatus ?? 'pending'
    nextTaskRecord.itemIndex = Array.isArray(nextTaskRecord.itemIndex) ? nextTaskRecord.itemIndex : []
    nextTaskRecord.rejectedItemCount = Number.isInteger(nextTaskRecord.rejectedItemCount)
      ? nextTaskRecord.rejectedItemCount
      : 0
    nextTaskRecord.diagnostics = cloneDiagnostics(nextTaskRecord.diagnostics)
    nextTaskRecord.errors = Array.isArray(nextTaskRecord.errors) ? nextTaskRecord.errors : []

    await writeJson(getTaskPath(taskId), nextTaskRecord)

    return nextTaskRecord
  }

  async function writePhaseCommands(taskId, phase, commands) {
    const commandsBySource = commands.reduce((accumulator, command) => {
      const source = normalizePlatformName(command.source)
      const entries = accumulator.get(source) ?? []
      entries.push(command)
      accumulator.set(source, entries)
      return accumulator
    }, new Map())

    await Promise.all(
      Array.from(commandsBySource.entries()).map(([source, sourceCommands]) =>
        writeJson(getPlatformPhasePath(taskId, source, phase), sourceCommands)
      )
    )
  }

  async function writeItems(taskId, items) {
    const itemsBySource = dedupeItems(items)
      .filter((item) => hasPrimaryWikiContent(item))
      .reduce((accumulator, item) => {
        const source = normalizePlatformName(item.source)
        const entries = accumulator.get(source) ?? []

        entries.push(item)
        accumulator.set(source, entries)
        return accumulator
      }, new Map())

    await Promise.all(
      Array.from(itemsBySource.entries()).map(async ([source, sourceItems]) => {
        const platformDir = getPlatformDir(taskId, source)
        const usedNames = await getExistingMarkdownNames(taskId, source)
        const files = sourceItems.map((item) => ({
          fileName: buildUniqueMarkdownName(usedNames, item.title),
          content: renderItemMarkdown(item),
        }))

        await mkdir(platformDir, { recursive: true })
        await Promise.all(
          files.map((file) => writeFile(join(platformDir, file.fileName), file.content))
        )
      })
    )
  }

  async function appendError(taskId, errorEntry) {
    return updateTask(taskId, (taskRecord) => {
      taskRecord.errors.push(errorEntry)
      return taskRecord
    })
  }

  async function writeWikiArtifacts(taskId, wikiArtifacts) {
    const pages = Array.isArray(wikiArtifacts?.pages) ? wikiArtifacts.pages : []

    await Promise.all(
      pages.map((page) => writeText(getWikiPath(taskId, page.relativePath), page.content))
    )

    const manifestPages = pages.map((page) => ({
      title: page.title,
      pageType: page.pageType,
      summary: page.summary,
      relativePath: `wiki/${page.relativePath}`,
      publicUrl: buildPublicUrl(taskId, `wiki/${page.relativePath}`),
    }))
    const entryPage =
      manifestPages.find((page) => page.pageType === 'index') ?? manifestPages[0] ?? null
    const overviewPage =
      manifestPages.find((page) => page.pageType === 'overview') ?? null
    const manifest = {
      taskId,
      entryPage,
      overviewPage,
      pageCount: manifestPages.length,
      pages: manifestPages,
    }

    await writeJson(getWikiPath(taskId, 'manifest.json'), manifest)

    return manifest
  }

  async function writeRunArtifact(taskId, name, value, format = 'json') {
    if (format === 'json' && TASK_DIAGNOSTIC_ARTIFACTS.has(name)) {
      await updateTask(taskId, (taskRecord) => {
        setDiagnosticArtifact(taskRecord, name, value)
        return taskRecord
      })

      return buildPublicUrl(taskId, 'task.json')
    }

    const fileName = format === 'text' ? `${name}.md` : `${name}.json`
    const artifactPath = getRunArtifactPath(taskId, fileName)

    if (format === 'text') {
      await writeText(artifactPath, value)
    } else {
      await writeJson(artifactPath, value)
    }

    return buildPublicUrl(taskId, `run/${fileName}`)
  }

  async function writeRejectedItems(taskId, rejectedItems) {
    const entries = Array.isArray(rejectedItems) ? rejectedItems : []

    return updateTask(taskId, (taskRecord) => {
      setDiagnosticArtifact(taskRecord, 'rejected-items', entries)
      return taskRecord
    })
  }

  async function readWikiManifest(taskId) {
    try {
      return await readJson(getWikiPath(taskId, 'manifest.json'))
    } catch (error) {
      if (error.code === 'ENOENT') {
        return null
      }

      throw error
    }
  }

  function getPlatformFilePhase(name) {
    if (name === 'discovery.json') {
      return 'discovery'
    }

    if (name === 'detail.json') {
      return 'detail'
    }

    return null
  }

  function getPlatformFileSortRank(file) {
    if (file.phase === 'discovery') {
      return 0
    }

    if (file.phase === 'detail') {
      return 1
    }

    return 2
  }

  async function listPlatformFiles(taskId, platform) {
    async function walk(relativeDir = '') {
      const dirPath = relativeDir
        ? join(getPlatformDir(taskId, platform), relativeDir)
        : getPlatformDir(taskId, platform)
      const entries = await readdir(dirPath, { withFileTypes: true })
      const files = []

      for (const entry of entries) {
        const relativePath = relativeDir ? join(relativeDir, entry.name) : entry.name

        if (entry.isDirectory()) {
          files.push(...(await walk(relativePath)))
          continue
        }

        files.push(relativePath)
      }

      return files
    }

    const files = await walk()

    return files
      .filter((relativePath) => ['.md', '.json'].includes(extname(relativePath)))
      .map((relativePath) => {
        const extension = extname(relativePath)
        const name = relativePath.split(sep).join('/')

        return {
          name,
          fileType: extension === '.md' ? 'markdown' : 'json',
          phase: getPlatformFilePhase(name),
          url: buildPublicUrl(taskId, `${platform}/${name}`),
        }
      })
      .sort((left, right) => {
        const rankDifference = getPlatformFileSortRank(left) - getPlatformFileSortRank(right)

        if (rankDifference !== 0) {
          return rankDifference
        }

        return left.name.localeCompare(right.name)
      })
  }

  async function listPlatforms(taskId) {
    const entries = await readdir(getTaskDir(taskId), { withFileTypes: true })
    const platforms = []

    for (const entry of entries) {
      if (!entry.isDirectory() || ['wiki', 'run'].includes(entry.name)) {
        continue
      }

      const files = await listPlatformFiles(taskId, entry.name)

      if (files.length === 0) {
        continue
      }

      platforms.push({
        platform: entry.name,
        files,
      })
    }

    return platforms.sort((left, right) => left.platform.localeCompare(right.platform))
  }

  async function buildItemArtifactLookup(taskId, platforms) {
    const byUrl = new Map()
    const bySourceTitle = new Map()

    await Promise.all(
      (Array.isArray(platforms) ? platforms : []).flatMap((platform) =>
        platform.files
          .filter((file) => file.fileType === 'markdown' && file.url)
          .map(async (file) => {
            const markdown = await readFile(join(getPlatformDir(taskId, platform.platform), file.name), 'utf8')
            const metadata = parseItemMarkdownMetadata(markdown)
            const artifact = {
              artifactName: file.name,
              artifactUrl: file.url,
            }
            const normalizedUrl = normalizeDedupeUrl(metadata.url)
            const titleKey = normalizeTitleKey(metadata.title || file.name)
            const sourceTitleKey = `${normalizePlatformName(platform.platform)}:${titleKey}`

            if (normalizedUrl) {
              byUrl.set(normalizedUrl, artifact)
            }

            if (titleKey) {
              bySourceTitle.set(sourceTitleKey, artifact)
            }
          })
      )
    )

    return {
      get(item) {
        const normalizedUrl = normalizeDedupeUrl(item?.url)

        if (normalizedUrl && byUrl.has(normalizedUrl)) {
          return byUrl.get(normalizedUrl)
        }

        const titleKey = `${normalizePlatformName(item?.source)}:${normalizeTitleKey(item?.title)}`
        return bySourceTitle.get(titleKey) ?? null
      },
    }
  }

  function getTaskSortTime(taskRecord) {
    const timestamp =
      taskRecord.finishedAt ??
      taskRecord.lastEventAt ??
      taskRecord.updatedAt ??
      taskRecord.createdAt ??
      ''
    const time = Date.parse(timestamp)

    return Number.isNaN(time) ? 0 : time
  }

  function parseTimestampMs(value) {
    const time = Date.parse(value ?? '')

    return Number.isNaN(time) ? null : time
  }

  function durationBetween(startedAt, finishedAt) {
    const startedAtMs = parseTimestampMs(startedAt)
    const finishedAtMs = parseTimestampMs(finishedAt)

    if (startedAtMs === null || finishedAtMs === null) {
      return null
    }

    return Math.max(0, finishedAtMs - startedAtMs)
  }

  function normalizeTimingNode(event) {
    return {
      node: event?.node ?? null,
      attempt: event?.attempt ?? null,
      status: event?.status ?? null,
      durationMs: Number.isFinite(event?.durationMs) ? event.durationMs : null,
    }
  }

  function buildTimingSummary(taskRecord) {
    const startedAt = taskRecord.startedAt ?? taskRecord.createdAt ?? null
    const compileWikiEvent = (Array.isArray(taskRecord.traceEvents) ? taskRecord.traceEvents : [])
      .filter((event) => event?.node === 'compileWiki' && Number.isFinite(event.durationMs))
      .at(-1)

    return {
      totalMs: durationBetween(startedAt, taskRecord.finishedAt),
      dataReadyMs: durationBetween(startedAt, taskRecord.dataReadyAt),
      wikiMs: Number.isFinite(compileWikiEvent?.durationMs)
        ? compileWikiEvent.durationMs
        : durationBetween(taskRecord.dataReadyAt, taskRecord.finishedAt),
      nodes: (Array.isArray(taskRecord.traceEvents) ? taskRecord.traceEvents : [])
        .filter((event) => event?.status && event?.status !== 'started')
        .map(normalizeTimingNode),
    }
  }

  async function listRecentTasks({ limit = 5 } = {}) {
    let entries

    try {
      entries = await readdir(getTasksDir(), { withFileTypes: true })
    } catch (error) {
      if (error.code === 'ENOENT') {
        return []
      }

      throw error
    }

    const tasks = []

    for (const entry of entries) {
      if (!entry.isDirectory()) {
        continue
      }

      const taskRecord = await getTask(entry.name)

      if (!taskRecord) {
        continue
      }

      const manifest = await readWikiManifest(taskRecord.taskId)
      const workspaceReady =
        ['completed', 'completed_with_errors'].includes(taskRecord.status) &&
        Boolean(manifest?.entryPage?.publicUrl)

      tasks.push({
        workspaceReady,
        sortTime: getTaskSortTime(taskRecord),
        taskId: taskRecord.taskId,
        query: taskRecord.query,
        status: taskRecord.status,
        createdAt: taskRecord.createdAt ?? null,
        finishedAt: taskRecord.finishedAt ?? null,
        dataReadyAt: taskRecord.dataReadyAt ?? null,
        reportStatus: taskRecord.reportStatus ?? 'pending',
        itemCount: taskRecord.itemIndex.length,
        errorCount: taskRecord.errors.length,
        timing: buildTimingSummary(taskRecord),
        wiki: {
          pageCount: manifest?.pageCount ?? 0,
          indexUrl: manifest?.entryPage?.publicUrl ?? null,
        },
      })
    }

    return tasks
      .sort((left, right) => {
        if (left.workspaceReady !== right.workspaceReady) {
          return left.workspaceReady ? -1 : 1
        }

        return right.sortTime - left.sortTime
      })
      .slice(0, Math.max(0, limit))
      .map(({ workspaceReady, sortTime, ...task }) => task)
  }

  function normalizeCommandDetail(taskId, command) {
    return {
      taskId,
      commandId: command.commandId ?? null,
      phase: command.phase ?? null,
      source: command.source ?? null,
      sourceKey: command.sourceKey ?? null,
      keyword: command.keyword ?? null,
      targetRef: command.targetRef ?? null,
      status: command.status ?? null,
      argv: Array.isArray(command.argv) ? command.argv : [],
      exitCode: Number.isInteger(command.exitCode) ? command.exitCode : null,
      durationMs: Number.isFinite(command.durationMs) ? command.durationMs : null,
      stdout: typeof command.stdout === 'string' ? command.stdout : '',
      stderr: typeof command.stderr === 'string' ? command.stderr : '',
    }
  }

  async function getCommandDetail(taskId, commandId) {
    const taskRecord = await getTask(taskId)

    if (!taskRecord || !commandId) {
      return null
    }

    const command = [
      ...(Array.isArray(taskRecord.discoveryCommands) ? taskRecord.discoveryCommands : []),
      ...(Array.isArray(taskRecord.detailCommands) ? taskRecord.detailCommands : []),
    ].find((entry) => entry?.commandId === commandId)

    return command ? normalizeCommandDetail(taskId, command) : null
  }

  function buildFinalAnswerSummary(taskRecord, wikiPageCount, itemCount, errorCount) {
    if (taskRecord.status === 'failed') {
      return `任务未能完成：${taskRecord.query}。当前保留 ${itemCount} 条有效证据、${wikiPageCount} 个 Wiki 页面，并记录 ${errorCount} 个错误或重试。`
    }

    if (taskRecord.reportStatus === 'skipped') {
      return `已完成调研并保留原始资料：${taskRecord.query}。当前任务产出 ${itemCount} 条有效证据，报告生成已跳过，执行中记录 ${errorCount} 个错误或重试。`
    }

    return `已完成调研并生成最终回答：${taskRecord.query}。当前任务产出 ${itemCount} 条有效证据、${wikiPageCount} 个 Wiki 页面，执行中记录 ${errorCount} 个错误或重试。`
  }

  function buildFinalAnswerHighlights(manifest, itemIndex) {
    const pages = Array.isArray(manifest?.pages) ? manifest.pages : []
    const highlightPages = pages
      .filter((page) => page?.pageType !== 'index' && page?.summary)
      .slice(0, 4)

    if (highlightPages.length > 0) {
      return highlightPages.map((page) => ({
        title: page.title,
        summary: page.summary,
        url: page.publicUrl ?? null,
      }))
    }

    return (Array.isArray(itemIndex) ? itemIndex : []).slice(0, 4).map((item) => ({
      title: item.title ?? '未命名证据',
      summary: [item.source, item.sourceKey, item.detailStatus].filter(Boolean).join(' · '),
      url: item.url ?? null,
    }))
  }

  function buildFinalAnswerLinks(manifest) {
    const links = []

    if (manifest?.entryPage?.publicUrl) {
      links.push({
        label: '打开 Wiki 总览',
        url: manifest.entryPage.publicUrl,
      })
    }

    if (manifest?.overviewPage?.publicUrl) {
      links.push({
        label: '打开 Overview',
        url: manifest.overviewPage.publicUrl,
      })
    }

    return links
  }

  async function getFinalAnswer(taskId) {
    const taskRecord = await getTask(taskId)

    if (!taskRecord) {
      return null
    }

    const manifest = await readWikiManifest(taskId)
    const score =
      taskRecord.diagnostics?.score ??
      (await readJsonIfExists(getRunArtifactPath(taskId, 'score.json')))
    const itemCount = taskRecord.itemIndex.length
    const errorCount = taskRecord.errors.length
    const wikiPageCount = manifest?.pageCount ?? 0

    return {
      taskId: taskRecord.taskId,
      status: taskRecord.status,
      summary: buildFinalAnswerSummary(taskRecord, wikiPageCount, itemCount, errorCount),
      highlights: buildFinalAnswerHighlights(manifest, taskRecord.itemIndex),
      metrics: {
        itemCount,
        errorCount,
        wikiPageCount,
        satisfactionScore: score?.satisfactionScore ?? null,
        coverageScore: score?.coverageScore ?? null,
      },
      links: buildFinalAnswerLinks(manifest),
    }
  }

  async function getTaskSummary(taskId) {
    const taskRecord = await getTask(taskId)

    if (!taskRecord) {
      return null
    }

    return {
      taskId: taskRecord.taskId,
      status: taskRecord.status,
      progress: cloneProgress(taskRecord.progress),
      activeNode: taskRecord.activeNode ?? null,
      lastEventAt: taskRecord.lastEventAt ?? null,
      dataReadyAt: taskRecord.dataReadyAt ?? null,
      reportStatus: taskRecord.reportStatus ?? 'pending',
      planSummary: buildPlanSummary(taskRecord),
      errorCount: taskRecord.errors.length,
      itemCount: taskRecord.itemIndex.length,
      rejectedItemCount: taskRecord.rejectedItemCount,
    }
  }

  async function getTaskDetail(taskId) {
    const taskRecord = await getTask(taskId)

    if (!taskRecord) {
      return null
    }

    const manifest = await readWikiManifest(taskId)
    const platforms = await listPlatforms(taskId)
    const itemArtifacts = await buildItemArtifactLookup(taskId, platforms)

    return {
      taskId: taskRecord.taskId,
      query: taskRecord.query,
      status: taskRecord.status,
      createdAt: taskRecord.createdAt ?? null,
      startedAt: taskRecord.startedAt ?? null,
      finishedAt: taskRecord.finishedAt ?? null,
      dataReadyAt: taskRecord.dataReadyAt ?? null,
      reportStatus: taskRecord.reportStatus ?? 'pending',
      progress: cloneProgress(taskRecord.progress),
      activeNode: taskRecord.activeNode ?? null,
      lastEventAt: taskRecord.lastEventAt ?? null,
      itemCount: taskRecord.itemIndex.length,
      errorCount: taskRecord.errors.length,
      timing: buildTimingSummary(taskRecord),
      items: taskRecord.itemIndex.map((item) => {
        const artifact = itemArtifacts.get(item)

        return {
          itemId: item.itemId ?? null,
          source: item.source ?? null,
          sourceKey: item.sourceKey ?? null,
          title: item.title ?? null,
          url: item.url ?? null,
          detailStatus: item.detailStatus ?? null,
          artifactName: artifact?.artifactName ?? null,
          artifactUrl: artifact?.artifactUrl ?? null,
        }
      }),
      platforms,
      wiki: {
        indexUrl: manifest?.entryPage?.publicUrl ?? null,
        overviewUrl: manifest?.overviewPage?.publicUrl ?? null,
        pageCount: manifest?.pageCount ?? 0,
        pages: Array.isArray(manifest?.pages)
          ? manifest.pages.map((page) => ({
              title: page.title,
              pageType: page.pageType,
              url: page.publicUrl,
            }))
          : [],
      },
    }
  }

  return {
    appendError,
    createTask,
    getCommandDetail,
    getFinalAnswer,
    getTask,
    getTaskDetail,
    getTaskDir,
    getWikiDir,
    listRecentTasks,
    getTaskSummary,
    getTaskPath,
    updateTask,
    writeRunArtifact,
    writeRejectedItems,
    writeWikiArtifacts,
    writeItems,
    writePhaseCommands,
  }
}
