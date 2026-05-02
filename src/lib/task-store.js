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

function cloneProgress(progress = {}) {
  return {
    ...DEFAULT_PROGRESS,
    ...progress,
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
    itemIndex: [],
    rejectedItemCount: 0,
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

function normalizePlatformName(value) {
  return sanitizeFileSegment(value, 'unknown')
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
      taskRecord.itemIndex = Array.isArray(taskRecord.itemIndex) ? taskRecord.itemIndex : []
      taskRecord.rejectedItemCount = Number.isInteger(taskRecord.rejectedItemCount)
        ? taskRecord.rejectedItemCount
        : 0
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
    nextTaskRecord.itemIndex = Array.isArray(nextTaskRecord.itemIndex) ? nextTaskRecord.itemIndex : []
    nextTaskRecord.rejectedItemCount = Number.isInteger(nextTaskRecord.rejectedItemCount)
      ? nextTaskRecord.rejectedItemCount
      : 0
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
    const itemsBySource = (Array.isArray(items) ? items : [])
      .filter((item) => hasPrimaryWikiContent(item))
      .reduce((accumulator, item) => {
      const source = normalizePlatformName(item.source)
      const entries = accumulator.get(source) ?? []
      entries.push(item)
      accumulator.set(source, entries)
      return accumulator
      }, new Map())

    for (const [source, sourceItems] of itemsBySource.entries()) {
      const usedNames = await getExistingMarkdownNames(taskId, source)

      for (const item of sourceItems) {
        const fileName = buildUniqueMarkdownName(usedNames, item.title)
        await writeText(join(getPlatformDir(taskId, source), fileName), renderItemMarkdown(item))
      }
    }
  }

  async function appendError(taskId, errorEntry) {
    return updateTask(taskId, (taskRecord) => {
      taskRecord.errors.push(errorEntry)
      return taskRecord
    })
  }

  async function writeWikiArtifacts(taskId, wikiArtifacts) {
    const pages = Array.isArray(wikiArtifacts?.pages) ? wikiArtifacts.pages : []

    for (const page of pages) {
      await writeText(getWikiPath(taskId, page.relativePath), page.content)
    }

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

    await writeRunArtifact(taskId, 'rejected-items', entries)

    return updateTask(taskId, (taskRecord) => {
      taskRecord.rejectedItemCount = entries.length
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

    return {
      taskId: taskRecord.taskId,
      query: taskRecord.query,
      status: taskRecord.status,
      createdAt: taskRecord.createdAt ?? null,
      startedAt: taskRecord.startedAt ?? null,
      finishedAt: taskRecord.finishedAt ?? null,
      progress: cloneProgress(taskRecord.progress),
      activeNode: taskRecord.activeNode ?? null,
      lastEventAt: taskRecord.lastEventAt ?? null,
      itemCount: taskRecord.itemIndex.length,
      errorCount: taskRecord.errors.length,
      items: taskRecord.itemIndex.map((item) => ({
        itemId: item.itemId ?? null,
        source: item.source ?? null,
        sourceKey: item.sourceKey ?? null,
        title: item.title ?? null,
        url: item.url ?? null,
        detailStatus: item.detailStatus ?? null,
      })),
      platforms: await listPlatforms(taskId),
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
    getTask,
    getTaskDetail,
    getTaskDir,
    getWikiDir,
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
