import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { dirname, extname, join, sep } from 'node:path'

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
    activePlan: null,
    discoveryCommands: [],
    detailCommands: [],
    progress: cloneProgress(),
    nodeHistory: [],
    activeNode: null,
    lastEventAt: now,
    itemIndex: [],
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

function sanitizeFileSegment(value, fallback = 'untitled') {
  const normalized = String(value ?? '')
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[. ]+|[. ]+$/g, '')

  return normalized || fallback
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
  const candidates = [item.transcript, item.articleContent, item.snippet]

  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.trim()) {
      return candidate.trim()
    }
  }

  return '暂无正文内容'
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
    const baseName = sanitizeFileSegment(title, 'untitled')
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
      taskRecord.activeNode = taskRecord.activeNode ?? null
      taskRecord.lastEventAt = taskRecord.lastEventAt ?? taskRecord.updatedAt ?? taskRecord.createdAt ?? null
      taskRecord.itemIndex = Array.isArray(taskRecord.itemIndex) ? taskRecord.itemIndex : []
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
    nextTaskRecord.activeNode = nextTaskRecord.activeNode ?? null
    nextTaskRecord.lastEventAt =
      nextTaskRecord.lastEventAt ?? nextTaskRecord.updatedAt ?? nextTaskRecord.createdAt ?? null
    nextTaskRecord.itemIndex = Array.isArray(nextTaskRecord.itemIndex) ? nextTaskRecord.itemIndex : []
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
    const itemsBySource = items.reduce((accumulator, item) => {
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
    const evidence = Array.isArray(wikiArtifacts?.evidence) ? wikiArtifacts.evidence : []

    for (const page of pages) {
      await writeText(getWikiPath(taskId, page.relativePath), page.content)
    }

    await writeJson(getWikiPath(taskId, 'evidence.json'), evidence)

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

  async function listRawPages(taskId) {
    async function walk(relativeDir = '') {
      const dirPath = relativeDir ? join(getTaskDir(taskId), relativeDir) : getTaskDir(taskId)
      const entries = await readdir(dirPath, { withFileTypes: true })
      const files = []

      for (const entry of entries) {
        const relativePath = relativeDir ? join(relativeDir, entry.name) : entry.name

        if (entry.name === 'task.json' || relativePath === 'wiki' || relativePath.startsWith(`wiki${sep}`)) {
          continue
        }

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
      .sort()
      .map((relativePath) => {
        const [platform = 'unknown'] = relativePath.split(sep)
        const extension = extname(relativePath)

        return {
          platform,
          fileType: extension === '.md' ? 'markdown' : 'json',
          url: buildPublicUrl(taskId, relativePath.split(sep).join('/')),
        }
      })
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
    }
  }

  async function getTaskDetail(taskId) {
    const taskRecord = await getTask(taskId)

    if (!taskRecord) {
      return null
    }

    const manifest = await readWikiManifest(taskId)
    const wikiCompileError =
      [...taskRecord.errors].reverse().find((entry) => entry.code === 'WIKI_COMPILE_FAILED') ?? null

    return {
      ...taskRecord,
      progress: cloneProgress(taskRecord.progress),
      nodeHistory: Array.isArray(taskRecord.nodeHistory) ? taskRecord.nodeHistory : [],
      activeNode: taskRecord.activeNode ?? null,
      lastEventAt: taskRecord.lastEventAt ?? null,
      planSummary: buildPlanSummary(taskRecord),
      errorCount: taskRecord.errors.length,
      itemCount: taskRecord.itemIndex.length,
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
      raw: {
        pages: await listRawPages(taskId),
      },
      wikiCompileError,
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
    writeWikiArtifacts,
    writeItems,
    writePhaseCommands,
  }
}
