export function getArtifactTitle(file) {
  const explicitTitle = String(file?.title ?? '').trim()

  if (explicitTitle) {
    return explicitTitle
  }

  const rawName = String(file?.name ?? '').split('/').pop() || ''
  return rawName.replace(/\.md$/i, '').trim() || '未命名证据'
}

export function collectArtifactGroups(platforms) {
  return (Array.isArray(platforms) ? platforms : [])
    .map((platform) => {
      const platformName = platform?.platform || 'unknown'
      const files = (Array.isArray(platform?.files) ? platform.files : [])
        .filter((file) => file?.fileType === 'markdown' && file?.url)
        .map((file) => ({
          ...file,
          platform: platformName,
          title: getArtifactTitle(file),
        }))

      return {
        platform: platformName,
        files,
      }
    })
    .filter((platform) => platform.files.length > 0)
}

function normalizeTextKey(value) {
  return String(value ?? '')
    .trim()
    .replace(/\.md$/i, '')
    .replace(/\s+/g, ' ')
    .toLocaleLowerCase()
}

function normalizeArticleUrl(value) {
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

function isProbablyUrl(value) {
  return /^https?:\/\//i.test(String(value ?? '').trim())
}

function inferSource(source, sourceKey) {
  const explicitSource = String(source ?? '').trim()

  if (explicitSource) {
    return explicitSource
  }

  const key = String(sourceKey ?? '').trim()

  if (!key) {
    return 'unknown'
  }

  return key.split('.')[0] || key || 'unknown'
}

function getArticleKey(article) {
  return getArticleKeys(article)[0]
}

function getArticleKeys(article) {
  const keys = []

  if (article?.itemId) {
    keys.push(`item:${article.itemId}`)
  }

  const url = normalizeArticleUrl(article?.url)

  if (url) {
    keys.push(`url:${url}`)
  }

  if (article?.artifactUrl) {
    keys.push(`artifact:${article.artifactUrl}`)
  }

  if (article?.commandId) {
    keys.push(`command:${article.commandId}`)
  }

  keys.push(`title:${inferSource(article?.source, article?.sourceKey)}:${normalizeTextKey(article?.title)}`)

  return keys
}

function normalizeArticleEntry(article) {
  const source = inferSource(article?.source, article?.sourceKey)
  const title = String(article?.title ?? '').trim()

  return {
    itemId: article?.itemId ?? null,
    source,
    sourceKey: article?.sourceKey ?? null,
    title: title || article?.url || article?.targetRef || '未命名文章',
    url: article?.url ?? null,
    detailStatus: article?.detailStatus ?? null,
    artifactName: article?.artifactName ?? null,
    artifactUrl: article?.artifactUrl ?? null,
    crawlStatus: article?.crawlStatus ?? null,
    commandId: article?.commandId ?? null,
    rank: Number.isFinite(article?.rank) ? article.rank : null,
    score: Number.isFinite(article?.score) ? article.score : null,
    matchedKeywords: Array.isArray(article?.matchedKeywords) ? article.matchedKeywords : [],
  }
}

function mergeArticle(existing, incoming) {
  const merged = { ...(existing ?? {}) }

  for (const [key, value] of Object.entries(incoming ?? {})) {
    if (value === null || value === undefined || value === '') {
      continue
    }

    if (key === 'title' && merged.title && value === incoming?.url) {
      continue
    }

    merged[key] = value
  }

  if (merged.artifactUrl) {
    merged.crawlStatus = 'ready'
    merged.detailStatus = '可打开详情'
  } else if (existing?.crawlStatus === 'ready' && incoming?.crawlStatus !== 'ready') {
    merged.crawlStatus = 'ready'
    merged.detailStatus = existing.detailStatus
  }

  return normalizeArticleEntry(merged)
}

export function mergeArticleEntries(existingArticles, incomingArticles) {
  const mergedArticles = []
  const indexByKey = new Map()

  function upsert(article) {
    const normalizedArticle = normalizeArticleEntry(article)
    const keys = getArticleKeys(normalizedArticle)
    const existingIndex = keys.map((key) => indexByKey.get(key)).find((index) => index !== undefined)

    if (existingIndex === undefined) {
      for (const key of keys) {
        indexByKey.set(key, mergedArticles.length)
      }
      mergedArticles.push(normalizedArticle)
      return
    }

    mergedArticles[existingIndex] = mergeArticle(mergedArticles[existingIndex], normalizedArticle)

    for (const key of getArticleKeys(mergedArticles[existingIndex])) {
      indexByKey.set(key, existingIndex)
    }
  }

  for (const article of Array.isArray(existingArticles) ? existingArticles : []) {
    upsert(article)
  }

  for (const article of Array.isArray(incomingArticles) ? incomingArticles : []) {
    upsert(article)
  }

  return mergedArticles
}

export function groupArticleEntries(articles) {
  const groups = new Map()

  for (const article of Array.isArray(articles) ? articles : []) {
    const normalizedArticle = normalizeArticleEntry(article)
    const platform = inferSource(normalizedArticle.source, normalizedArticle.sourceKey)
    const entries = groups.get(platform) ?? []

    entries.push(normalizedArticle)
    groups.set(platform, entries)
  }

  return Array.from(groups.entries()).map(([platform, entries]) => ({
    platform,
    articles: entries,
  }))
}

export function collectTaskArticles(task) {
  return collectArticleGroups(task).flatMap((group) =>
    group.articles.map((article) =>
      normalizeArticleEntry({
        ...article,
        source: article.source ?? group.platform,
      })
    )
  )
}

export function collectPersistedTaskArticles(task) {
  return collectTaskArticles(task).filter((article) => Boolean(article.artifactUrl))
}

function createCandidateArticle(candidate) {
  return {
    itemId: null,
    source: inferSource(candidate?.source, candidate?.sourceKey),
    sourceKey: candidate?.sourceKey ?? null,
    title: candidate?.title ?? candidate?.url ?? '未命名候选来源',
    url: candidate?.url ?? null,
    detailStatus: '发现候选',
    crawlStatus: 'candidate',
    rank: candidate?.rank ?? null,
  }
}

function createCommandArticle(payload, status) {
  const failed = status === 'failed' || status === 'timed_out' || payload?.exitCode > 0
  const skipped = status === 'skipped'
  const targetRef = String(payload?.targetRef ?? '').trim()

  return {
    itemId: null,
    source: inferSource(payload?.source, payload?.sourceKey),
    sourceKey: payload?.sourceKey ?? null,
    title: payload?.title ?? '',
    url: isProbablyUrl(targetRef) ? targetRef : null,
    targetRef,
    detailStatus:
      status === 'running'
        ? '正在抓取'
        : failed
          ? '抓取失败'
          : skipped
            ? '已跳过'
            : '抓取完成',
    crawlStatus:
      status === 'running'
        ? 'fetching'
        : failed
          ? 'failed'
          : skipped
            ? 'skipped'
            : 'fetched',
    commandId: payload?.commandId ?? null,
  }
}

function createAcceptedArticle(payload) {
  return {
    itemId: payload?.itemId ?? null,
    source: payload?.source ?? null,
    sourceKey: payload?.sourceKey ?? null,
    title: payload?.title ?? null,
    url: payload?.url ?? null,
    detailStatus: '可用证据',
    crawlStatus: 'accepted',
    score: payload?.score ?? null,
    matchedKeywords: Array.isArray(payload?.matchedKeywords) ? payload.matchedKeywords : [],
  }
}

export function applyCrawlDataEvent(existingArticles, event) {
  const payload = event?.payload || {}

  if (event?.type === 'node.completed' && payload.node === 'runDiscovery') {
    const candidates = Array.isArray(payload.summary?.candidates) ? payload.summary.candidates : []

    return mergeArticleEntries(existingArticles, candidates.map(createCandidateArticle))
  }

  if (event?.type === 'command.started' && payload.phase === 'detail') {
    return mergeArticleEntries(existingArticles, [createCommandArticle(payload, 'running')])
  }

  if (event?.type === 'command.completed' && payload.phase === 'detail') {
    return mergeArticleEntries(existingArticles, [createCommandArticle(payload, payload.status || 'completed')])
  }

  if (event?.type === 'item.accepted') {
    return mergeArticleEntries(existingArticles, [createAcceptedArticle(payload)])
  }

  return Array.isArray(existingArticles) ? existingArticles.slice() : []
}

function collectMarkdownFilesByPlatform(platforms) {
  return collectArtifactGroups(platforms).reduce((groups, group) => {
    groups.set(
      normalizeTextKey(group.platform),
      group.files.map((file) => ({
        ...file,
        titleKey: normalizeTextKey(getArtifactTitle(file)),
      }))
    )
    return groups
  }, new Map())
}

function findArticleArtifact(item, filesByPlatform, usedArtifactUrls) {
  const platformKey = normalizeTextKey(item?.source)
  const titleKey = normalizeTextKey(item?.title)
  const platformFiles = filesByPlatform.get(platformKey) ?? []
  const allFiles = Array.from(filesByPlatform.values()).flat()
  const candidates = platformFiles.length > 0 ? platformFiles : allFiles

  const matchedFile = candidates.find(
    (file) => file.titleKey === titleKey && !usedArtifactUrls.has(file.url)
  )

  if (matchedFile) {
    usedArtifactUrls.add(matchedFile.url)
  }

  return matchedFile ?? null
}

function createArticleEntry(item, artifact) {
  return {
    itemId: item?.itemId ?? null,
    source: item?.source ?? artifact?.platform ?? null,
    sourceKey: item?.sourceKey ?? null,
    title: item?.title ?? getArtifactTitle(artifact),
    url: item?.url ?? null,
    detailStatus: item?.detailStatus ?? null,
    artifactName: item?.artifactName ?? artifact?.name ?? null,
    artifactUrl: item?.artifactUrl ?? artifact?.url ?? null,
  }
}

export function collectArticleGroups(task) {
  const items = Array.isArray(task?.items) ? task.items : []
  const filesByPlatform = collectMarkdownFilesByPlatform(task?.platforms)
  const usedArtifactUrls = new Set()

  if (items.length === 0) {
    return Array.from(filesByPlatform.entries())
      .map(([, files]) => ({
        platform: files[0]?.platform ?? 'unknown',
        articles: files.map((file) => createArticleEntry(null, file)),
      }))
      .filter((group) => group.articles.length > 0)
  }

  const groups = new Map()

  for (const item of items) {
    const artifact = findArticleArtifact(item, filesByPlatform, usedArtifactUrls)
    const platform = item?.source ?? artifact?.platform ?? 'unknown'
    const articles = groups.get(platform) ?? []

    articles.push(createArticleEntry(item, artifact))
    groups.set(platform, articles)
  }

  return Array.from(groups.entries()).map(([platform, articles]) => ({
    platform,
    articles,
  }))
}

export function parseArtifactMarkdown(markdown, fallbackTitle) {
  const normalizedMarkdown = String(markdown ?? '').replace(/\r\n/g, '\n')
  const lines = normalizedMarkdown.split('\n')
  const titleLine = lines.find((line) => /^#\s+/.test(line))
  const contentHeadingIndex = lines.findIndex((line) => /^##\s*内容\s*$/.test(line.trim()))
  const metadataLines = contentHeadingIndex >= 0 ? lines.slice(0, contentHeadingIndex) : lines
  const metadata = {}

  for (const line of metadataLines) {
    const match = line.match(/^- ([^:：]+)[:：]\s*(.*)$/)

    if (match) {
      metadata[match[1].trim()] = match[2].trim()
    }
  }

  const body =
    contentHeadingIndex >= 0
      ? lines.slice(contentHeadingIndex + 1).join('\n').trim()
      : normalizedMarkdown.trim()

  return {
    title: titleLine?.replace(/^#\s+/, '').trim() || fallbackTitle || '未命名证据',
    metadata,
    body,
    raw: normalizedMarkdown,
  }
}

export function getArtifactSourceUrl(detail) {
  const url = String(detail?.metadata?.URL ?? detail?.metadata?.url ?? '').trim()
  return url === '未知' ? '' : url
}

export function normalizeArtifactFetchUrl(url, currentHref = globalThis.location?.href) {
  const rawUrl = String(url ?? '').trim()

  if (!rawUrl) {
    return ''
  }

  if (rawUrl.startsWith('/data/tasks/')) {
    return rawUrl
  }

  if (rawUrl.startsWith('data/tasks/')) {
    return `/${rawUrl}`
  }

  try {
    const parsedUrl = new URL(rawUrl, currentHref)
    const path = `${parsedUrl.pathname}${parsedUrl.search}${parsedUrl.hash}`

    return parsedUrl.pathname.startsWith('/data/tasks/') ? path : rawUrl
  } catch {
    return rawUrl
  }
}
