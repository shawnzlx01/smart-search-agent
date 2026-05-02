import { access, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { tmpdir } from 'node:os'
import { sanitizeFileSegment, sanitizeTitleFileSegment } from './file-name.js'
import { DEFAULT_WIKI_SOURCE_MAX_CHARS } from './wiki-defaults.js'
import { pickWikiContent, truncateWikiContent } from './wiki-content.js'

const LLM_WIKI_COMPILER_VERSION = '0.3.0'
const DEFAULT_COMMAND_TIMEOUT_MS = 180000
const LOG_PREVIEW_LENGTH = 1200

function createWikiCompilerError(code, message, cause) {
  const error = new Error(message)
  error.code = code

  if (cause) {
    error.cause = cause
  }

  return error
}

function truncateLogPreview(value, maxLength = LOG_PREVIEW_LENGTH) {
  const text = String(value ?? '')

  if (text.length <= maxLength) {
    return text
  }

  return `${text.slice(0, maxLength)}...`
}

function noopLogger() {}

function normalizeOpenAIBaseUrl(value) {
  const normalized = String(value ?? '').trim().replace(/\/+$/g, '')

  if (!normalized) {
    return value
  }

  return normalized.endsWith('/v1') ? normalized : `${normalized}/v1`
}

function renderSourceMarkdown(item, content) {
  const title = item.title?.trim() || 'Untitled'
  const author = item.author?.trim() || '未知'
  const publishedAt = item.publishedAt?.trim() || '未知'
  const url = item.url?.trim() || '未知'
  const contentType = item.contentType?.trim() || 'unknown'

  return [
    `# ${title}`,
    '',
    `- 平台: ${item.source}`,
    `- 类型: ${contentType}`,
    `- 作者: ${author}`,
    `- 发布时间: ${publishedAt}`,
    `- URL: ${url}`,
    '',
    '## 内容',
    '',
    content || '暂无正文内容',
    '',
  ].join('\n')
}

async function writeSources(rootDir, items, maxSourceChars) {
  const sourcesDir = join(rootDir, 'sources')
  const usedNames = new Set()
  let contentTruncatedCount = 0

  await mkdir(sourcesDir, { recursive: true })

  for (const [index, item] of items.entries()) {
    const platform = sanitizeFileSegment(item.source, 'unknown')
    const title = sanitizeTitleFileSegment(item.title, `source-${index + 1}`)
    const baseName = `${platform}-${title}`
    let fileName = `${baseName}.md`
    let suffix = 2

    while (usedNames.has(fileName)) {
      fileName = `${baseName}-${suffix}.md`
      suffix += 1
    }

    usedNames.add(fileName)
    const content = pickWikiContent(item)
    const truncatedContent = truncateWikiContent(content, maxSourceChars)

    if (truncatedContent.wasTruncated) {
      contentTruncatedCount += 1
    }

    await writeFile(join(sourcesDir, fileName), renderSourceMarkdown(item, truncatedContent.content))
  }

  return {
    contentTruncatedCount,
  }
}

async function fileExists(path) {
  try {
    await access(path)
    return true
  } catch {
    return false
  }
}

async function listMarkdownFiles(rootDir) {
  async function walk(dir) {
    const entries = await readdir(dir, { withFileTypes: true })
    const files = []

    for (const entry of entries) {
      const path = join(dir, entry.name)

      if (entry.isDirectory()) {
        files.push(...(await walk(path)))
        continue
      }

      if (entry.isFile() && entry.name.endsWith('.md')) {
        files.push(path)
      }
    }

    return files
  }

  if (!(await fileExists(rootDir))) {
    return []
  }

  return walk(rootDir)
}

function extractFrontmatterValue(content, field) {
  const match = content.match(/^---\n([\s\S]*?)\n---/)

  if (!match) {
    return null
  }

  const line = match[1]
    .split('\n')
    .find((entry) => entry.trim().startsWith(`${field}:`))

  if (!line) {
    return null
  }

  return line
    .slice(line.indexOf(':') + 1)
    .trim()
    .replace(/^["']|["']$/g, '')
}

function summarizePage(content) {
  return (
    extractFrontmatterValue(content, 'summary') ??
    content
      .split('\n')
      .map((line) => line.trim())
      .find((line) => line && !line.startsWith('#') && !line.startsWith('---')) ??
    ''
  )
}

function pageTitleFromPath(relativePath, content) {
  const frontmatterTitle = extractFrontmatterValue(content, 'title')

  if (frontmatterTitle) {
    return frontmatterTitle
  }

  const heading = content.match(/^#\s+(.+)$/m)?.[1]?.trim()

  if (heading) {
    return heading
  }

  return relativePath.replace(/\.md$/, '')
}

function pageTypeFromPath(relativePath) {
  if (relativePath === 'index.md') {
    return 'index'
  }

  if (relativePath === 'MOC.md') {
    return 'moc'
  }

  if (relativePath.startsWith('concepts/')) {
    return 'concept'
  }

  if (relativePath.startsWith('queries/')) {
    return 'query'
  }

  return 'wiki'
}

async function readWikiPages(rootDir) {
  const wikiDir = join(rootDir, 'wiki')
  const markdownFiles = await listMarkdownFiles(wikiDir)
  const pages = []

  for (const filePath of markdownFiles.sort()) {
    const content = await readFile(filePath, 'utf8')
    const relativePath = relative(wikiDir, filePath).split('\\').join('/')

    pages.push({
      title: pageTitleFromPath(relativePath, content),
      pageType: pageTypeFromPath(relativePath),
      summary: summarizePage(content),
      relativePath,
      content,
    })
  }

  return pages.sort((left, right) => {
    if (left.relativePath === 'index.md') {
      return -1
    }

    if (right.relativePath === 'index.md') {
      return 1
    }

    return left.relativePath.localeCompare(right.relativePath)
  })
}

function buildCompilerEnv(baseEnv) {
  const env = { ...baseEnv }

  if (!env.LLMWIKI_PROVIDER && env.OPENAI_API_KEY) {
    env.LLMWIKI_PROVIDER = 'openai'
  }

  if (!env.LLMWIKI_MODEL && env.OPENAI_MODEL) {
    env.LLMWIKI_MODEL = env.OPENAI_MODEL
  }

  if (env.OPENAI_BASE_URL) {
    env.OPENAI_BASE_URL = normalizeOpenAIBaseUrl(env.OPENAI_BASE_URL)
  }

  return env
}

async function defaultRunCommand({ cwd, env, timeoutMs, commandArgs }) {
  const startedAt = Date.now()
  const child = Bun.spawn(commandArgs, {
    cwd,
    env,
    stdout: 'pipe',
    stderr: 'pipe',
  })
  let didTimeout = false
  const timer = setTimeout(() => {
    didTimeout = true
    child.kill()
  }, timeoutMs)
  const [exitCode, stdout, stderr] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ])

  clearTimeout(timer)

  return {
    durationMs: Date.now() - startedAt,
    exitCode: didTimeout ? 124 : exitCode,
    timedOut: didTimeout,
    stdout,
    stderr: didTimeout ? 'Command timed out' : stderr,
  }
}

async function resolveCommandArgs(cliCommand, cwd) {
  if (Array.isArray(cliCommand) && cliCommand.length > 0) {
    return {
      commandArgs: [...cliCommand, 'compile'],
      commandSource: 'configured',
    }
  }

  const localBin = join(cwd, 'node_modules', '.bin', 'llmwiki')

  if (await fileExists(localBin)) {
    return {
      commandArgs: [localBin, 'compile'],
      commandSource: 'local_bin',
    }
  }

  return {
    commandArgs: ['npx', '-y', `llm-wiki-compiler@${LLM_WIKI_COMPILER_VERSION}`, 'compile'],
    commandSource: 'npx',
  }
}

export function createWikiCompiler({
  env = process.env,
  cwd = process.cwd(),
  timeoutMs = DEFAULT_COMMAND_TIMEOUT_MS,
  maxSourceChars = DEFAULT_WIKI_SOURCE_MAX_CHARS,
  cliCommand = null,
  runCommand = defaultRunCommand,
  createWorkspace = () => mkdtemp(join(tmpdir(), 'smart-search-agent-llmwiki-')),
  cleanup = true,
  logger = noopLogger,
} = {}) {
  async function compile({ items, selectionSummary = null }) {
    if (!Array.isArray(items) || items.length === 0) {
      return {
        pages: [],
      }
    }

    const workspace = await createWorkspace()

    try {
      const sourceWriteSummary = await writeSources(workspace, items, maxSourceChars)

      const { commandArgs, commandSource } = await resolveCommandArgs(cliCommand, cwd)
      const selectedSources = Array.isArray(selectionSummary?.selectedSources)
        ? selectionSummary.selectedSources
        : [...new Set(items.map((item) => item.source).filter(Boolean))]
      const totalItemCount = selectionSummary?.totalItemCount ?? items.length
      const selectedItemCount = selectionSummary?.selectedItemCount ?? items.length
      const skippedItemCount = selectionSummary?.skippedItemCount ?? Math.max(totalItemCount - items.length, 0)
      logger({
        level: 'info',
        message: 'wiki_compile_started',
        workspace,
        itemCount: items.length,
        totalItemCount,
        selectedItemCount,
        skippedItemCount,
        selectedSources,
        timeoutMs,
        commandArgs,
        commandSource,
        contentTruncatedCount: sourceWriteSummary.contentTruncatedCount,
      })
      const result = await runCommand({
        cwd: workspace,
        env: buildCompilerEnv(env),
        timeoutMs,
        commandArgs,
      })
      logger({
        level: result.exitCode === 0 ? 'info' : 'error',
        message: 'wiki_compile_command_completed',
        workspace,
        itemCount: items.length,
        totalItemCount,
        selectedItemCount,
        skippedItemCount,
        selectedSources,
        timeoutMs,
        commandArgs,
        commandSource,
        exitCode: result.exitCode,
        timedOut: result.timedOut ?? false,
        durationMs: result.durationMs ?? null,
        stdoutPreview: truncateLogPreview(result.stdout),
        stderrPreview: truncateLogPreview(result.stderr),
        contentTruncatedCount: sourceWriteSummary.contentTruncatedCount,
      })

      if (result.exitCode !== 0) {
        throw createWikiCompilerError(
          'LLM_WIKI_COMPILE_COMMAND_FAILED',
          result.stderr || result.stdout || `llmwiki compile exited with ${result.exitCode}`
        )
      }

      const pages = await readWikiPages(workspace)

      if (pages.length === 0) {
        throw createWikiCompilerError(
          'LLM_WIKI_COMPILE_EMPTY',
          'llmwiki compile completed without generating markdown pages'
        )
      }

      return {
        pages,
      }
    } finally {
      if (cleanup) {
        await rm(workspace, { recursive: true, force: true })
      }
    }
  }

  return {
    compile,
  }
}
