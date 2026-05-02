function extractJsonPayload(text) {
  const source = text.trim()
  const firstBracketIndex = Math.min(
    ...['[', '{']
      .map((token) => source.indexOf(token))
      .filter((index) => index >= 0)
  )

  if (!Number.isFinite(firstBracketIndex)) {
    throw new Error('OPENCLI_JSON_PAYLOAD_NOT_FOUND')
  }

  const opening = source[firstBracketIndex]
  const closing = opening === '[' ? ']' : '}'
  let depth = 0
  let inString = false
  let isEscaped = false

  for (let index = firstBracketIndex; index < source.length; index += 1) {
    const char = source[index]

    if (isEscaped) {
      isEscaped = false
      continue
    }

    if (char === '\\') {
      isEscaped = true
      continue
    }

    if (char === '"') {
      inString = !inString
      continue
    }

    if (inString) {
      continue
    }

    if (char === opening) {
      depth += 1
    }

    if (char === closing) {
      depth -= 1

      if (depth === 0) {
        return source.slice(firstBracketIndex, index + 1)
      }
    }
  }

  throw new Error('OPENCLI_JSON_PAYLOAD_INCOMPLETE')
}

function parseJsonOutput(text) {
  return JSON.parse(extractJsonPayload(text))
}

function kvArrayToObject(rows) {
  if (!Array.isArray(rows)) {
    return rows ?? {}
  }

  return rows.reduce((accumulator, row) => {
    if (row?.field) {
      accumulator[row.field] = row.value ?? null
    }

    return accumulator
  }, {})
}

function buildDiscoveryCommand({ source, sourceKey, argv, keyword, contentType }) {
  return {
    source,
    sourceKey,
    argv,
    keyword,
    contentType,
    timeoutMs: 45000,
  }
}

function buildDetailCommand({
  source,
  sourceKey,
  argv,
  candidateId,
  targetRef,
  contentType,
  timeoutMs = 45000,
  ...metadata
}) {
  return {
    source,
    sourceKey,
    argv,
    candidateId,
    targetRef,
    contentType,
    timeoutMs,
    ...metadata,
  }
}

function to36KrCandidate(row, command) {
  return {
    candidateId: `cand_${crypto.randomUUID().slice(0, 8)}`,
    source: '36kr',
    sourceKey: command.sourceKey,
    contentType: 'article',
    title: row.title,
    url: row.url,
    snippet: null,
    rank: row.rank ?? null,
    publishedAt: row.date || null,
    dedupeKey: row.url,
    discoveryCommandId: command.commandId,
    raw: row,
  }
}

function extractZhihuQuestionId(url) {
  const match = url?.match(/question\/(\d+)/)
  return match?.[1] ?? null
}

function isZhihuArticleUrl(url) {
  return /zhuanlan\.zhihu\.com\/p\//.test(String(url ?? ''))
}

function extractWeiboPostId(url) {
  const patterns = [/\/detail\/(\d+)/, /mblogid=([^&]+)/, /weibo\.com\/\d+\/([^/?]+)/]

  for (const pattern of patterns) {
    const match = url?.match(pattern)

    if (match?.[1]) {
      return match[1]
    }
  }

  return null
}

function extractXiaohongshuNoteId(url) {
  const match = url?.match(/\/explore\/([^/?]+)/)
  return match?.[1] ?? null
}

function extractArxivPaperId(value) {
  const source = String(value ?? '').trim()
  const match = source.match(/(?:arxiv\.org\/abs\/)?([0-9]{4}\.[0-9]{4,5}(?:v\d+)?)/i)
  return match?.[1] ?? null
}

function extractBilibiliBvid(value) {
  const match = String(value ?? '').match(/(BV[0-9A-Za-z]+)/)
  return match?.[1] ?? null
}

function extractJikePostId(value) {
  const match = String(value ?? '').match(/\/originalPost\/([^/?#]+)/)
  return match?.[1] ?? null
}

function extractTiebaThreadId(value) {
  const match = String(value ?? '').match(/\/p\/(\d+)/)
  return match?.[1] ?? null
}

function extractHupuThreadId(value) {
  const match = String(value ?? '').match(/\/(\d+)(?:\.html)?(?:[?#].*)?$/)
  return match?.[1] ?? null
}

function extractLinuxDoTopicId(value) {
  const match = String(value ?? '').match(/\/t\/(?:[^/]+\/)?(\d+)/)
  return match?.[1] ?? null
}

function extractTwitterTweetId(value) {
  const source = String(value ?? '').trim()
  const match = source.match(/status\/(\d+)/) ?? source.match(/^(\d{8,})$/)
  return match?.[1] ?? null
}

function extractImdbId(value) {
  const match = String(value ?? '').match(/\b((?:tt|nm)\d+)\b/i)
  return match?.[1] ?? null
}

function extractXiaoyuzhouPodcastId(value) {
  const source = String(value ?? '').trim()
  const match = source.match(/xiaoyuzhoufm\.com\/podcast\/([^/?#]+)/i)
  return match?.[1] ?? null
}

function extractXueqiuSymbol(value) {
  const source = String(value ?? '').trim()
  const match = source.match(/xueqiu\.com\/S\/([^/?#]+)/i)

  if (match?.[1]) {
    return match[1]
  }

  return /^[A-Z]{0,3}\d{5,6}$|^[A-Z]{1,6}$/.test(source) ? source : null
}

function extractWereadBookId(value) {
  const source = String(value ?? '').trim()
  const match =
    source.match(/bookDetail\/([^/?#]+)/i) ??
    source.match(/[?&]bookId=([^&#]+)/i)

  return match?.[1] ?? null
}

function extractZsxqTopicId(value) {
  const source = String(value ?? '').trim()
  const match =
    source.match(/topic[_-]?detail\/(\d+)/i) ??
    source.match(/topics?\/(\d+)/i)

  return match?.[1] ?? null
}

function firstObjectPayload(text) {
  const payload = parseJsonOutput(text)

  if (Array.isArray(payload)) {
    return payload[0] ?? {}
  }

  return payload ?? {}
}

function extractMarkdownFromWebReadRun(detailRun) {
  if (!detailRun) {
    return null
  }

  if (typeof detailRun.capturedMarkdown === 'string' && detailRun.capturedMarkdown.trim()) {
    return detailRun.capturedMarkdown.trim()
  }

  const payload = firstObjectPayload(detailRun.stdout ?? '{}')
  return pickText(payload, ['markdown', 'content', 'text', 'body'])
}

function normalizeWebReadMetadata(detailRun) {
  if (!detailRun) {
    return {}
  }

  try {
    return firstObjectPayload(detailRun.stdout ?? '{}')
  } catch {
    return {}
  }
}

function rowsToMarkdown(rows) {
  if (!Array.isArray(rows)) {
    return null
  }

  const sections = rows
    .map((row) => {
      const type = stringifyFieldValue(row?.type)
      const author = stringifyFieldValue(row?.author)
      const score = stringifyFieldValue(row?.score)
      const field = stringifyFieldValue(row?.field)
      const value = stringifyFieldValue(row?.value)
      const directText = pickText(row, [
        'markdown',
        'content',
        'text',
        'body',
        'summary',
        'description',
        'extract',
        'abstract',
        'intro',
        'title',
        'name',
        'comment_preview',
        'comments',
        'duration',
        'date',
        'price',
        'changePercent',
        'marketCap',
      ])
      const text = directText ?? (field && value ? `${field}: ${value}` : null)
      const headerParts = [type, author, score ? `${score} points` : null].filter(Boolean)

      if (!text) {
        return null
      }

      return [headerParts.length > 0 ? `### ${headerParts.join(' - ')}` : null, text]
        .filter(Boolean)
        .join('\n\n')
    })
    .filter(Boolean)

  return sections.join('\n\n') || null
}

function normalizeRedditReadDetail(detailRun) {
  if (!detailRun) {
    return {
      content: null,
      metadata: {},
    }
  }

  const payload = parseJsonOutput(detailRun.stdout ?? '[]')
  const rows = normalizeOpenCliRows(payload)

  return {
    content: rowsToMarkdown(rows),
    metadata: {
      rows,
    },
  }
}

function clampArxivLimit(discoveryLimit) {
  return String(Math.min(Number(discoveryLimit) || 10, 25))
}

function safeParseJsonOutput(text) {
  try {
    return parseJsonOutput(text)
  } catch {
    return null
  }
}

function firstPayloadObject(payload) {
  if (Array.isArray(payload)) {
    return payload.find(isPlainObject) ?? {}
  }

  return isPlainObject(payload) ? payload : {}
}

function rowsToText(rows, fields) {
  return rows
    .map((row) => pickText(row, fields))
    .filter(Boolean)
    .join('\n')
}

function normalizeGenericDetail(detailRun) {
  if (!detailRun) {
    return {
      content: null,
      metadata: {},
    }
  }

  const payload = safeParseJsonOutput(detailRun.stdout ?? '')

  if (Array.isArray(payload)) {
    return {
      content: rowsToMarkdown(payload),
      metadata: {
        rows: payload,
      },
    }
  }

  const detail = firstPayloadObject(payload)
  return {
    content: joinTextFields(detail, [
      'markdown',
      'content',
      'body',
      'text',
      'summary',
      'description',
      'abstract',
      'extract',
      'intro',
      'title',
      'name',
      'comment_preview',
      'comments',
      'price',
      'changePercent',
      'marketCap',
    ]),
    metadata: detail,
  }
}

function normalizeBilibiliSubtitle(detailRun) {
  const payload = safeParseJsonOutput(detailRun?.stdout ?? '')
  const rows = normalizeOpenCliRows(payload)
  const transcript = rowsToText(rows, ['text', 'content', 'body', 'subtitle'])

  return {
    transcript: transcript || null,
    rows,
  }
}

function pickRawText(candidate, fields) {
  return pickText(candidate?.raw, fields)
}

function pickCandidateReference(candidate, fields) {
  return pickRawText(candidate, fields) ?? candidate?.url ?? null
}

const DEFAULT_TITLE_FIELDS = ['title', 'name', 'topic', 'desc', 'text', 'content', 'question', 'keyword']
const DEFAULT_URL_FIELDS = ['url', 'link', 'href', 'permalink']
const DEFAULT_SNIPPET_FIELDS = [
  'snippet',
  'description',
  'summary',
  'tagline',
  'abstract',
  'desc',
  'body',
  'content',
  'text',
  'extract',
]
const DEFAULT_AUTHOR_FIELDS = ['author', 'authors', 'channel', 'source', 'member', 'publication']
const DEFAULT_DATE_FIELDS = ['date', 'time', 'published', 'publishedAt', 'publish_time', 'created', 'created_at', 'year']

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function stringifyFieldValue(value) {
  if (value == null) {
    return null
  }

  if (Array.isArray(value)) {
    const text = value.map((item) => stringifyFieldValue(item)).filter(Boolean).join(', ')
    return text || null
  }

  if (isPlainObject(value)) {
    return null
  }

  const text = String(value).trim()
  return text || null
}

function pickText(row, fields) {
  for (const field of fields) {
    const value = stringifyFieldValue(row?.[field])

    if (value) {
      return value
    }
  }

  return null
}

function joinTextFields(row, fields) {
  return fields.map((field) => stringifyFieldValue(row?.[field])).filter(Boolean).join('\n\n') || null
}

function normalizeOpenCliRows(payload) {
  if (Array.isArray(payload)) {
    return payload
  }

  if (!isPlainObject(payload)) {
    return []
  }

  for (const key of ['items', 'results', 'data', 'posts', 'articles', 'topics', 'entries']) {
    if (Array.isArray(payload[key])) {
      return payload[key]
    }
  }

  return [payload]
}

function normalizeKeywords(keywords) {
  return Array.isArray(keywords)
    ? keywords.map((keyword) => String(keyword ?? '').trim()).filter(Boolean)
    : []
}

function clampDiscoveryLimit(discoveryLimit, { defaultLimit = 10, maxLimit } = {}) {
  const numericLimit = Number(discoveryLimit) || defaultLimit
  return String(maxLimit ? Math.min(numericLimit, maxLimit) : numericLimit)
}

function buildOpenCliArgv({ command, keywordMode, keywordOption, keyword, discoveryLimit, limit, extraArgs }) {
  const argv = ['opencli', ...command]

  if (keywordMode === 'argument') {
    argv.push(keyword)
  }

  if (keywordMode === 'option') {
    argv.push(keywordOption, keyword)
  }

  if (limit !== false) {
    argv.push('--limit', clampDiscoveryLimit(discoveryLimit, limit))
  }

  argv.push(...(extraArgs ?? []), '-f', 'json')
  return argv
}

function createOpenCliSourceEntry(config) {
  const keywordMode = config.keywordMode ?? 'argument'
  const detailStrategy = config.detailStrategy ?? null
  const titleFields = config.titleFields ?? DEFAULT_TITLE_FIELDS
  const urlFields = config.urlFields ?? DEFAULT_URL_FIELDS
  const snippetFields = config.snippetFields ?? DEFAULT_SNIPPET_FIELDS
  const contentFields = config.contentFields ?? DEFAULT_SNIPPET_FIELDS
  const authorFields = config.authorFields ?? DEFAULT_AUTHOR_FIELDS
  const dateFields = config.dateFields ?? DEFAULT_DATE_FIELDS

  return {
    sourceKey: config.sourceKey,
    source: config.source,
    description: config.description,
    contentType: config.contentType,
    supportsDetail: Boolean(detailStrategy),
    buildDiscoveryCommands({ keywords, discoveryLimit }) {
      const normalizedKeywords = normalizeKeywords(keywords)
      const commandKeywords = keywordMode === 'none' ? [normalizedKeywords[0] ?? null] : normalizedKeywords

      return commandKeywords.map((keyword) =>
        buildDiscoveryCommand({
          source: config.source,
          sourceKey: config.sourceKey,
          keyword,
          contentType: config.contentType,
          argv: buildOpenCliArgv({
            command: config.command,
            keywordMode,
            keywordOption: config.keywordOption ?? '--keyword',
            keyword,
            discoveryLimit,
            limit: config.limit,
            extraArgs: config.extraArgs,
          }),
        })
      )
    },
    parseDiscoveryOutput(commandRun) {
      return normalizeOpenCliRows(parseJsonOutput(commandRun.stdout)).map((row, index) => {
        const content = joinTextFields(row, contentFields)
        const title =
          pickText(row, titleFields) ??
          content?.slice(0, 120) ??
          `${config.source} result ${index + 1}`
        const url = pickText(row, urlFields)
        const snippet = pickText(row, snippetFields) ?? content

        return {
          candidateId: `cand_${crypto.randomUUID().slice(0, 8)}`,
          source: config.source,
          sourceKey: commandRun.sourceKey,
          contentType: config.contentType,
          title,
          url,
          snippet,
          rank: row.rank ?? index + 1,
          publishedAt: pickText(row, dateFields),
          dedupeKey: url ?? `${config.sourceKey}:${title}`,
          discoveryCommandId: commandRun.commandId,
          discoveryKeyword: commandRun.keyword ?? null,
          raw: row,
        }
      })
    },
    buildDetailCommands(candidate) {
      if (!detailStrategy) {
        return []
      }

      if (detailStrategy === 'reddit') {
        if (!candidate?.url) {
          return []
        }

        return [
          buildDetailCommand({
            source: config.source,
            sourceKey: 'reddit.read',
            candidateId: candidate.candidateId,
            targetRef: candidate.url,
            contentType: candidate.contentType,
            argv: [
              'opencli',
              'reddit',
              'read',
              candidate.url,
              '--limit',
              '25',
              '--depth',
              '2',
              '--replies',
              '5',
              '-f',
              'json',
            ],
            timeoutMs: 60000,
          }),
        ]
      }

      if (detailStrategy === 'web') {
        if (!candidate?.url) {
          return []
        }

        return [
          buildDetailCommand({
            source: config.source,
            sourceKey: 'web.read',
            candidateId: candidate.candidateId,
            targetRef: candidate.url,
            contentType: candidate.contentType,
            argv: [
              'opencli',
              'web',
              'read',
              '--url',
              candidate.url,
              '--download-images',
              'false',
              '--wait',
              '1',
              '-f',
              'json',
            ],
            captureSavedMarkdown: true,
            timeoutMs: 60000,
          }),
        ]
      }

      if (detailStrategy === 'wikipedia') {
        const title = pickRawText(candidate, ['title']) ?? candidate.title

        if (!title) {
          return []
        }

        return [
          buildDetailCommand({
            source: config.source,
            sourceKey: 'wikipedia.summary',
            candidateId: candidate.candidateId,
            targetRef: title,
            contentType: candidate.contentType,
            argv: ['opencli', 'wikipedia', 'summary', title, '--lang', 'en', '-f', 'json'],
          }),
        ]
      }

      if (detailStrategy === 'bilibili') {
        const bvid =
          pickRawText(candidate, ['bvid']) ??
          extractBilibiliBvid(candidate.url) ??
          pickRawText(candidate, ['id'])

        if (!bvid) {
          return []
        }

        return [
          buildDetailCommand({
            source: config.source,
            sourceKey: 'bilibili.video',
            candidateId: candidate.candidateId,
            targetRef: bvid,
            contentType: candidate.contentType,
            argv: ['opencli', 'bilibili', 'video', bvid, '-f', 'json'],
          }),
          buildDetailCommand({
            source: config.source,
            sourceKey: 'bilibili.subtitle',
            candidateId: candidate.candidateId,
            targetRef: bvid,
            contentType: candidate.contentType,
            argv: ['opencli', 'bilibili', 'subtitle', bvid, '-f', 'json'],
          }),
        ]
      }

      if (detailStrategy === 'jike') {
        const postId = pickRawText(candidate, ['id']) ?? extractJikePostId(candidate.url)

        if (!postId) {
          return []
        }

        return [
          buildDetailCommand({
            source: config.source,
            sourceKey: 'jike.post',
            candidateId: candidate.candidateId,
            targetRef: postId,
            contentType: candidate.contentType,
            argv: ['opencli', 'jike', 'post', postId, '-f', 'json'],
          }),
        ]
      }

      if (detailStrategy === 'tieba') {
        const threadId = pickRawText(candidate, ['id', 'tid']) ?? extractTiebaThreadId(candidate.url)

        if (!threadId) {
          return []
        }

        return [
          buildDetailCommand({
            source: config.source,
            sourceKey: 'tieba.read',
            candidateId: candidate.candidateId,
            targetRef: threadId,
            contentType: candidate.contentType,
            argv: ['opencli', 'tieba', 'read', threadId, '-f', 'json'],
          }),
        ]
      }

      if (detailStrategy === 'hupu') {
        const threadId = pickRawText(candidate, ['tid', 'id']) ?? extractHupuThreadId(candidate.url)

        if (!threadId) {
          return []
        }

        return [
          buildDetailCommand({
            source: config.source,
            sourceKey: 'hupu.detail',
            candidateId: candidate.candidateId,
            targetRef: threadId,
            contentType: candidate.contentType,
            argv: ['opencli', 'hupu', 'detail', threadId, '-f', 'json'],
          }),
        ]
      }

      if (detailStrategy === 'nowcoder') {
        const postId = pickRawText(candidate, ['id', 'uuid', 'postId']) ?? candidate.url

        if (!postId) {
          return []
        }

        return [
          buildDetailCommand({
            source: config.source,
            sourceKey: 'nowcoder.detail',
            candidateId: candidate.candidateId,
            targetRef: postId,
            contentType: candidate.contentType,
            argv: ['opencli', 'nowcoder', 'detail', postId, '-f', 'json'],
          }),
        ]
      }

      if (detailStrategy === 'twitter') {
        const tweetId =
          pickRawText(candidate, ['id', 'tweetId', 'tweet_id']) ??
          extractTwitterTweetId(candidate.url)

        if (!tweetId) {
          return []
        }

        return [
          buildDetailCommand({
            source: config.source,
            sourceKey: 'twitter.thread',
            candidateId: candidate.candidateId,
            targetRef: tweetId,
            contentType: candidate.contentType,
            argv: ['opencli', 'twitter', 'thread', tweetId, '--limit', '25', '-f', 'json'],
            timeoutMs: 60000,
          }),
        ]
      }

      if (detailStrategy === 'bluesky') {
        const postRef = pickCandidateReference(candidate, ['uri', 'url'])

        if (!postRef) {
          return []
        }

        return [
          buildDetailCommand({
            source: config.source,
            sourceKey: 'bluesky.thread',
            candidateId: candidate.candidateId,
            targetRef: postRef,
            contentType: candidate.contentType,
            argv: ['opencli', 'bluesky', 'thread', postRef, '--limit', '20', '-f', 'json'],
          }),
        ]
      }

      if (detailStrategy === 'apple-podcasts') {
        const podcastId = pickRawText(candidate, ['id', 'collectionId', 'collection_id'])

        if (!podcastId) {
          return []
        }

        return [
          buildDetailCommand({
            source: config.source,
            sourceKey: 'apple-podcasts.episodes',
            candidateId: candidate.candidateId,
            targetRef: podcastId,
            contentType: candidate.contentType,
            argv: ['opencli', 'apple-podcasts', 'episodes', podcastId, '--limit', '10', '-f', 'json'],
          }),
        ]
      }

      if (detailStrategy === 'imdb') {
        const imdbId = pickRawText(candidate, ['id']) ?? extractImdbId(candidate.url)

        if (!imdbId) {
          return []
        }

        const type = String(pickRawText(candidate, ['type', 'category']) ?? '').toLowerCase()
        const isPerson = imdbId.startsWith('nm') || type.includes('person') || type.includes('name')
        const commandName = isPerson ? 'person' : 'title'
        const argv = ['opencli', 'imdb', commandName, imdbId]

        if (isPerson) {
          argv.push('--limit', '10')
        }

        argv.push('-f', 'json')

        return [
          buildDetailCommand({
            source: config.source,
            sourceKey: `imdb.${commandName}`,
            candidateId: candidate.candidateId,
            targetRef: imdbId,
            contentType: candidate.contentType,
            argv,
          }),
        ]
      }

      if (detailStrategy === 'xiaoyuzhou-podcast') {
        const podcastId =
          pickRawText(candidate, ['id', 'pid', 'podcastId', 'podcast_id']) ??
          extractXiaoyuzhouPodcastId(candidate.url) ??
          candidate.discoveryKeyword

        if (!podcastId) {
          return []
        }

        return [
          buildDetailCommand({
            source: config.source,
            sourceKey: 'xiaoyuzhou.podcast-episodes',
            candidateId: candidate.candidateId,
            targetRef: podcastId,
            contentType: candidate.contentType,
            argv: ['opencli', 'xiaoyuzhou', 'podcast-episodes', podcastId, '--limit', '10', '-f', 'json'],
          }),
        ]
      }

      if (detailStrategy === 'xueqiu') {
        const symbol =
          pickRawText(candidate, ['symbol', 'code']) ??
          extractXueqiuSymbol(candidate.url)

        if (!symbol) {
          return []
        }

        return [
          buildDetailCommand({
            source: config.source,
            sourceKey: 'xueqiu.stock',
            candidateId: candidate.candidateId,
            targetRef: symbol,
            contentType: candidate.contentType,
            argv: ['opencli', 'xueqiu', 'stock', symbol, '-f', 'json'],
          }),
          buildDetailCommand({
            source: config.source,
            sourceKey: 'xueqiu.comments',
            candidateId: candidate.candidateId,
            targetRef: symbol,
            contentType: candidate.contentType,
            argv: ['opencli', 'xueqiu', 'comments', symbol, '--limit', '10', '-f', 'json'],
          }),
        ]
      }

      if (detailStrategy === 'weread') {
        const bookId =
          pickRawText(candidate, ['bookId', 'book_id', 'id']) ??
          extractWereadBookId(candidate.url)

        if (!bookId) {
          return []
        }

        return [
          buildDetailCommand({
            source: config.source,
            sourceKey: 'weread.book',
            candidateId: candidate.candidateId,
            targetRef: bookId,
            contentType: candidate.contentType,
            argv: ['opencli', 'weread', 'book', bookId, '-f', 'json'],
          }),
        ]
      }

      if (detailStrategy === 'zsxq') {
        const topicId =
          pickRawText(candidate, ['topic_id', 'topicId', 'id']) ??
          extractZsxqTopicId(candidate.url)

        if (!topicId) {
          return []
        }

        return [
          buildDetailCommand({
            source: config.source,
            sourceKey: 'zsxq.topic',
            candidateId: candidate.candidateId,
            targetRef: topicId,
            contentType: candidate.contentType,
            argv: ['opencli', 'zsxq', 'topic', topicId, '--comment_limit', '20', '-f', 'json'],
          }),
        ]
      }

      if (detailStrategy === 'bloomberg') {
        if (!candidate?.url) {
          return []
        }

        return [
          buildDetailCommand({
            source: config.source,
            sourceKey: 'bloomberg.news',
            candidateId: candidate.candidateId,
            targetRef: candidate.url,
            contentType: candidate.contentType,
            argv: ['opencli', 'bloomberg', 'news', candidate.url, '-f', 'json'],
            timeoutMs: 60000,
          }),
        ]
      }

      if (detailStrategy === 'lesswrong') {
        const postRef = pickCandidateReference(candidate, ['id', 'url'])

        if (!postRef) {
          return []
        }

        return [
          buildDetailCommand({
            source: config.source,
            sourceKey: 'lesswrong.read',
            candidateId: candidate.candidateId,
            targetRef: postRef,
            contentType: candidate.contentType,
            argv: ['opencli', 'lesswrong', 'read', postRef, '-f', 'json'],
          }),
        ]
      }

      if (detailStrategy === 'sinablog') {
        if (!candidate?.url) {
          return []
        }

        return [
          buildDetailCommand({
            source: config.source,
            sourceKey: 'sinablog.article',
            candidateId: candidate.candidateId,
            targetRef: candidate.url,
            contentType: candidate.contentType,
            argv: ['opencli', 'sinablog', 'article', candidate.url, '-f', 'json'],
          }),
        ]
      }

      if (detailStrategy === 'linux-do') {
        const topicId =
          pickRawText(candidate, ['id', 'topicId', 'topic_id']) ??
          extractLinuxDoTopicId(candidate.url)

        if (!topicId) {
          return []
        }

        return [
          buildDetailCommand({
            source: config.source,
            sourceKey: 'linux-do.topic-content',
            candidateId: candidate.candidateId,
            targetRef: topicId,
            contentType: candidate.contentType,
            argv: ['opencli', 'linux-do', 'topic-content', topicId, '-f', 'json'],
            timeoutMs: 60000,
          }),
        ]
      }

      return []
    },
    normalizeItem({ taskId, candidate, detailRuns, createItemId }) {
      const detailRun = detailRuns[0] ?? null
      let articleContent = null
      let transcript = null
      let detailMetadata = {}
      let title = candidate.title
      let url = candidate.url
      let author = pickText(candidate.raw, authorFields)
      let publishedAt = candidate.publishedAt

      if (detailStrategy === 'web') {
        detailMetadata = normalizeWebReadMetadata(detailRun)
        articleContent = extractMarkdownFromWebReadRun(detailRun)
      } else if (detailStrategy === 'reddit') {
        const detail = normalizeRedditReadDetail(detailRun)
        detailMetadata = detail.metadata
        articleContent = detail.content
      } else if (detailStrategy === 'wikipedia') {
        const detail = firstPayloadObject(safeParseJsonOutput(detailRun?.stdout ?? ''))
        title = detail.title ?? title
        url = detail.url ?? detail.content_urls?.desktop?.page ?? url
        articleContent = pickText(detail, ['extract', 'summary', 'content', 'text'])
        detailMetadata = detail
      } else if (detailStrategy === 'bilibili') {
        const detailBySourceKey = Object.fromEntries(
          detailRuns.map((run) => [run.sourceKey, firstPayloadObject(safeParseJsonOutput(run.stdout ?? ''))])
        )
        const subtitleDetail = normalizeBilibiliSubtitle(
          detailRuns.find((run) => run.sourceKey === 'bilibili.subtitle')
        )
        const videoDetail = detailBySourceKey['bilibili.video'] ?? {}

        title = videoDetail.title ?? title
        url = videoDetail.url ?? url
        author = videoDetail.author ?? videoDetail.owner ?? videoDetail.channel ?? author
        publishedAt = videoDetail.published ?? videoDetail.created_at ?? publishedAt
        articleContent = joinTextFields(videoDetail, ['description', 'desc', 'content', 'summary'])
        transcript = subtitleDetail.transcript
        detailMetadata = {
          video: videoDetail,
          subtitle: subtitleDetail.rows,
        }
      } else if (detailStrategy) {
        const normalizedDetails = detailRuns.map((run) => normalizeGenericDetail(run))
        const detailObjects = normalizedDetails.map((detail) => detail.metadata).filter(isPlainObject)
        const firstDetail = detailObjects[0] ?? {}

        title = firstDetail.title ?? firstDetail.name ?? title
        url = firstDetail.url ?? firstDetail.link ?? url
        author = firstDetail.author ?? firstDetail.user ?? firstDetail.member ?? author
        publishedAt = firstDetail.published ?? firstDetail.publishedAt ?? firstDetail.created ?? firstDetail.time ?? publishedAt
        articleContent = normalizedDetails.map((detail) => detail.content).filter(Boolean).join('\n\n') || null
        detailMetadata = detailObjects.length === 1 ? firstDetail : { details: detailObjects }
      }

      return {
        itemId: createItemId(),
        taskId,
        source: config.source,
        sourceKey: candidate.sourceKey,
        contentType: config.contentType,
        title,
        url,
        author,
        publishedAt,
        snippet: candidate.snippet,
        articleContent,
        transcript,
        metadata: {
          ...candidate.raw,
          detail: detailMetadata,
        },
        discoveryCommandId: candidate.discoveryCommandId,
        detailCommandIds: detailRuns.map((run) => run.commandId),
        detailStatus: articleContent || transcript ? 'succeeded' : candidate.snippet ? 'search_only' : 'missing',
        rawRefs: {
          candidate: candidate.raw,
        },
      }
    },
  }
}

function buildOpenCliInformationEntries() {
  return [
    createOpenCliSourceEntry({
      sourceKey: 'google.search',
      source: 'google',
      description: 'Google web search for international webpages and articles',
      contentType: 'webpage',
      command: ['google', 'search'],
      extraArgs: ['--lang', 'en'],
      limit: { defaultLimit: 10, maxLimit: 100 },
      detailStrategy: 'web',
    }),
    createOpenCliSourceEntry({
      sourceKey: 'google-news.search',
      source: 'google-news',
      description: 'Google News headlines and topic search',
      contentType: 'article',
      command: ['google', 'news'],
      extraArgs: ['--lang', 'en', '--region', 'US'],
      detailStrategy: 'web',
    }),
    createOpenCliSourceEntry({
      sourceKey: 'google-trends.daily',
      source: 'google-trends',
      description: 'Google Trends daily trending searches',
      contentType: 'trend',
      command: ['google', 'trends'],
      keywordMode: 'none',
      extraArgs: ['--region', 'US'],
      titleFields: ['title'],
      snippetFields: ['traffic', 'date'],
      contentFields: ['title', 'traffic', 'date'],
    }),
    createOpenCliSourceEntry({
      sourceKey: 'google-scholar.search',
      source: 'google-scholar',
      description: 'Google Scholar academic paper search',
      contentType: 'paper',
      command: ['google-scholar', 'search'],
      limit: { defaultLimit: 10, maxLimit: 20 },
      snippetFields: ['authors', 'source', 'journal', 'year', 'cited'],
      contentFields: ['authors', 'source', 'journal', 'year', 'cited'],
      detailStrategy: 'web',
    }),
    createOpenCliSourceEntry({
      sourceKey: 'wikipedia.search',
      source: 'wikipedia',
      description: 'Wikipedia article search',
      contentType: 'article',
      command: ['wikipedia', 'search'],
      extraArgs: ['--lang', 'en'],
      detailStrategy: 'wikipedia',
    }),
    createOpenCliSourceEntry({
      sourceKey: 'reddit.search',
      source: 'reddit',
      description: 'Reddit posts and discussion search',
      contentType: 'discussion',
      command: ['reddit', 'search'],
      extraArgs: ['--sort', 'relevance', '--time', 'all'],
      snippetFields: ['subreddit', 'author', 'score', 'comments'],
      contentFields: ['title', 'subreddit', 'author', 'score', 'comments'],
      detailStrategy: 'reddit',
    }),
    createOpenCliSourceEntry({
      sourceKey: 'twitter.search',
      source: 'twitter',
      description: 'Twitter/X tweet search',
      contentType: 'post',
      command: ['twitter', 'search'],
      extraArgs: ['--filter', 'top'],
      titleFields: ['text', 'title', 'id'],
      snippetFields: ['text'],
      contentFields: ['text'],
      detailStrategy: 'twitter',
    }),
    createOpenCliSourceEntry({
      sourceKey: 'facebook.search',
      source: 'facebook',
      description: 'Facebook people, page, and post search',
      contentType: 'post',
      command: ['facebook', 'search'],
    }),
    createOpenCliSourceEntry({
      sourceKey: 'bluesky.trending',
      source: 'bluesky',
      description: 'Bluesky trending topics',
      contentType: 'trend',
      command: ['bluesky', 'trending'],
      keywordMode: 'none',
      titleFields: ['topic', 'title'],
      urlFields: ['link', 'url'],
      snippetFields: ['topic'],
      contentFields: ['topic'],
      detailStrategy: 'bluesky',
    }),
    createOpenCliSourceEntry({
      sourceKey: 'tiktok.search',
      source: 'tiktok',
      description: 'TikTok video search',
      contentType: 'video',
      command: ['tiktok', 'search'],
      titleFields: ['title', 'text', 'author'],
      snippetFields: ['description', 'text', 'author', 'likes', 'views'],
      contentFields: ['description', 'text'],
    }),
    createOpenCliSourceEntry({
      sourceKey: 'medium.search',
      source: 'medium',
      description: 'Medium article search',
      contentType: 'article',
      command: ['medium', 'search'],
      snippetFields: ['author', 'date', 'readTime', 'claps'],
      contentFields: ['title', 'author', 'date', 'readTime', 'claps'],
      detailStrategy: 'web',
    }),
    createOpenCliSourceEntry({
      sourceKey: 'substack.search',
      source: 'substack',
      description: 'Substack post and newsletter search',
      contentType: 'article',
      command: ['substack', 'search'],
      extraArgs: ['--type', 'posts'],
      detailStrategy: 'web',
    }),
    createOpenCliSourceEntry({
      sourceKey: 'stackoverflow.search',
      source: 'stackoverflow',
      description: 'Stack Overflow question search',
      contentType: 'discussion',
      command: ['stackoverflow', 'search'],
      snippetFields: ['score', 'answers'],
      contentFields: ['title', 'score', 'answers'],
      detailStrategy: 'web',
    }),
    createOpenCliSourceEntry({
      sourceKey: 'hackernews.search',
      source: 'hackernews',
      description: 'Hacker News story search',
      contentType: 'discussion',
      command: ['hackernews', 'search'],
      extraArgs: ['--sort', 'relevance'],
      snippetFields: ['score', 'author', 'comments'],
      contentFields: ['title', 'score', 'author', 'comments'],
      detailStrategy: 'web',
    }),
    createOpenCliSourceEntry({
      sourceKey: 'bbc.news',
      source: 'bbc',
      description: 'BBC News RSS headlines',
      contentType: 'article',
      command: ['bbc', 'news'],
      keywordMode: 'none',
      limit: { defaultLimit: 20, maxLimit: 50 },
      detailStrategy: 'web',
    }),
    createOpenCliSourceEntry({
      sourceKey: 'reuters.search',
      source: 'reuters',
      description: 'Reuters news search',
      contentType: 'article',
      command: ['reuters', 'search'],
      limit: { defaultLimit: 10, maxLimit: 40 },
      snippetFields: ['section', 'date'],
      contentFields: ['title', 'section', 'date'],
      detailStrategy: 'web',
    }),
    createOpenCliSourceEntry({
      sourceKey: 'bloomberg.tech',
      source: 'bloomberg',
      description: 'Bloomberg Technology top stories',
      contentType: 'article',
      command: ['bloomberg', 'tech'],
      keywordMode: 'none',
      limit: { defaultLimit: 5, maxLimit: 20 },
      urlFields: ['link', 'url'],
      snippetFields: ['summary'],
      contentFields: ['summary'],
      detailStrategy: 'bloomberg',
    }),
    createOpenCliSourceEntry({
      sourceKey: 'bloomberg.markets',
      source: 'bloomberg',
      description: 'Bloomberg Markets top stories',
      contentType: 'article',
      command: ['bloomberg', 'markets'],
      keywordMode: 'none',
      limit: { defaultLimit: 5, maxLimit: 20 },
      urlFields: ['link', 'url'],
      snippetFields: ['summary'],
      contentFields: ['summary'],
      detailStrategy: 'bloomberg',
    }),
    createOpenCliSourceEntry({
      sourceKey: 'bloomberg.politics',
      source: 'bloomberg',
      description: 'Bloomberg Politics top stories',
      contentType: 'article',
      command: ['bloomberg', 'politics'],
      keywordMode: 'none',
      limit: { defaultLimit: 5, maxLimit: 20 },
      urlFields: ['link', 'url'],
      snippetFields: ['summary'],
      contentFields: ['summary'],
      detailStrategy: 'bloomberg',
    }),
    createOpenCliSourceEntry({
      sourceKey: 'producthunt.today',
      source: 'producthunt',
      description: "Today's Product Hunt launches",
      contentType: 'product',
      command: ['producthunt', 'today'],
      keywordMode: 'none',
      titleFields: ['name', 'title'],
      snippetFields: ['tagline', 'author'],
      contentFields: ['tagline', 'author'],
      detailStrategy: 'web',
    }),
    createOpenCliSourceEntry({
      sourceKey: 'producthunt.posts',
      source: 'producthunt',
      description: 'Latest Product Hunt launches with optional category context',
      contentType: 'product',
      command: ['producthunt', 'posts'],
      keywordMode: 'none',
      limit: { defaultLimit: 20, maxLimit: 50 },
      titleFields: ['name', 'title'],
      snippetFields: ['tagline', 'author', 'date'],
      contentFields: ['tagline', 'author', 'date'],
      detailStrategy: 'web',
    }),
    createOpenCliSourceEntry({
      sourceKey: 'devto.tag',
      source: 'devto',
      description: 'DEV.to latest articles by tag',
      contentType: 'article',
      command: ['devto', 'tag'],
      snippetFields: ['author', 'reactions', 'comments', 'tags'],
      contentFields: ['title', 'author', 'reactions', 'comments', 'tags'],
      detailStrategy: 'web',
    }),
    createOpenCliSourceEntry({
      sourceKey: 'lesswrong.tag',
      source: 'lesswrong',
      description: 'LessWrong posts by tag',
      contentType: 'article',
      command: ['lesswrong', 'tag'],
      snippetFields: ['author', 'karma', 'comments'],
      contentFields: ['title', 'author', 'karma', 'comments'],
      detailStrategy: 'lesswrong',
    }),
    createOpenCliSourceEntry({
      sourceKey: 'lobsters.tag',
      source: 'lobsters',
      description: 'Lobsters stories by tag',
      contentType: 'discussion',
      command: ['lobsters', 'tag'],
      snippetFields: ['score', 'author', 'comments', 'tags'],
      contentFields: ['title', 'score', 'author', 'comments', 'tags'],
    }),
    createOpenCliSourceEntry({
      sourceKey: 'apple-podcasts.search',
      source: 'apple-podcasts',
      description: 'Apple Podcasts search',
      contentType: 'podcast',
      command: ['apple-podcasts', 'search'],
      snippetFields: ['author', 'episodes', 'genre'],
      contentFields: ['title', 'author', 'episodes', 'genre'],
      detailStrategy: 'apple-podcasts',
    }),
    createOpenCliSourceEntry({
      sourceKey: 'imdb.search',
      source: 'imdb',
      description: 'IMDb movie, TV, and people search',
      contentType: 'media',
      command: ['imdb', 'search'],
      detailStrategy: 'imdb',
    }),
    createOpenCliSourceEntry({
      sourceKey: 'bilibili.search',
      source: 'bilibili',
      description: 'Bilibili video and creator search',
      contentType: 'video',
      command: ['bilibili', 'search'],
      extraArgs: ['--type', 'video'],
      snippetFields: ['author', 'score'],
      contentFields: ['title', 'author', 'score'],
      detailStrategy: 'bilibili',
    }),
    createOpenCliSourceEntry({
      sourceKey: 'douyin.hashtag',
      source: 'douyin',
      description: 'Douyin topic and hashtag search',
      contentType: 'topic',
      command: ['douyin', 'hashtag', 'search'],
      keywordMode: 'option',
      titleFields: ['name', 'title'],
      snippetFields: ['view_count', 'id'],
      contentFields: ['name', 'view_count'],
    }),
    createOpenCliSourceEntry({
      sourceKey: 'jike.search',
      source: 'jike',
      description: 'Jike post search',
      contentType: 'post',
      command: ['jike', 'search'],
      titleFields: ['content', 'title'],
      snippetFields: ['content'],
      contentFields: ['content'],
      detailStrategy: 'jike',
    }),
    createOpenCliSourceEntry({
      sourceKey: 'douban.search',
      source: 'douban',
      description: 'Douban movie, book, and music search',
      contentType: 'media',
      command: ['douban', 'search'],
      extraArgs: ['--type', 'book'],
      snippetFields: ['abstract', 'rating'],
      contentFields: ['abstract', 'rating'],
      detailStrategy: 'web',
    }),
    createOpenCliSourceEntry({
      sourceKey: 'tieba.search',
      source: 'tieba',
      description: 'Baidu Tieba post search',
      contentType: 'discussion',
      command: ['tieba', 'search'],
      extraArgs: ['--page', '1'],
      snippetFields: ['forum', 'author', 'time'],
      contentFields: ['title', 'forum', 'author', 'time'],
      detailStrategy: 'tieba',
    }),
    createOpenCliSourceEntry({
      sourceKey: 'sinablog.search',
      source: 'sinablog',
      description: 'Sina Blog article search',
      contentType: 'article',
      command: ['sinablog', 'search'],
      detailStrategy: 'sinablog',
    }),
    createOpenCliSourceEntry({
      sourceKey: 'hupu.search',
      source: 'hupu',
      description: 'Hupu forum post search',
      contentType: 'discussion',
      command: ['hupu', 'search'],
      extraArgs: ['--sort', 'general'],
      snippetFields: ['author', 'replies', 'lights', 'forum'],
      contentFields: ['title', 'author', 'replies', 'lights', 'forum'],
      detailStrategy: 'hupu',
    }),
    createOpenCliSourceEntry({
      sourceKey: 'linux-do.search',
      source: 'linux-do',
      description: 'linux.do topic search',
      contentType: 'discussion',
      command: ['linux-do', 'search'],
      snippetFields: ['views', 'likes', 'replies'],
      contentFields: ['title', 'views', 'likes', 'replies'],
      detailStrategy: 'linux-do',
    }),
    createOpenCliSourceEntry({
      sourceKey: 'nowcoder.search',
      source: 'nowcoder',
      description: 'Nowcoder community full-text search',
      contentType: 'discussion',
      command: ['nowcoder', 'search'],
      extraArgs: ['--type', 'all'],
      snippetFields: ['content', 'author', 'school'],
      contentFields: ['content'],
      detailStrategy: 'nowcoder',
    }),
    createOpenCliSourceEntry({
      sourceKey: 'v2ex.latest',
      source: 'v2ex',
      description: 'V2EX latest topics',
      contentType: 'discussion',
      command: ['v2ex', 'latest'],
      keywordMode: 'none',
      snippetFields: ['node', 'replies'],
      contentFields: ['title', 'node', 'replies'],
      detailStrategy: 'web',
    }),
    createOpenCliSourceEntry({
      sourceKey: 'v2ex.hot',
      source: 'v2ex',
      description: 'V2EX hot topics',
      contentType: 'discussion',
      command: ['v2ex', 'hot'],
      keywordMode: 'none',
      snippetFields: ['node', 'replies'],
      contentFields: ['title', 'node', 'replies'],
      detailStrategy: 'web',
    }),
    createOpenCliSourceEntry({
      sourceKey: 'xiaoyuzhou.podcast',
      source: 'xiaoyuzhou',
      description: 'Xiaoyuzhou podcast profile by podcast ID',
      contentType: 'podcast',
      command: ['xiaoyuzhou', 'podcast'],
      limit: false,
      snippetFields: ['author', 'description', 'subscribers', 'episodes', 'updated'],
      contentFields: ['description'],
      detailStrategy: 'xiaoyuzhou-podcast',
    }),
    createOpenCliSourceEntry({
      sourceKey: 'baidu-scholar.search',
      source: 'baidu-scholar',
      description: 'Baidu Scholar paper search',
      contentType: 'paper',
      command: ['baidu-scholar', 'search'],
      limit: { defaultLimit: 10, maxLimit: 20 },
      snippetFields: ['authors', 'journal', 'year', 'cited'],
      contentFields: ['authors', 'journal', 'year', 'cited'],
      detailStrategy: 'web',
    }),
    createOpenCliSourceEntry({
      sourceKey: 'cnki.search',
      source: 'cnki',
      description: 'CNKI overseas academic paper search',
      contentType: 'paper',
      command: ['cnki', 'search'],
      limit: { defaultLimit: 10, maxLimit: 20 },
      snippetFields: ['authors', 'journal', 'date'],
      contentFields: ['authors', 'journal', 'date'],
      detailStrategy: 'web',
    }),
    createOpenCliSourceEntry({
      sourceKey: 'wanfang.search',
      source: 'wanfang',
      description: 'Wanfang academic paper search',
      contentType: 'paper',
      command: ['wanfang', 'search'],
      limit: { defaultLimit: 10, maxLimit: 20 },
      snippetFields: ['authors', 'source', 'year', 'type', 'cited'],
      contentFields: ['authors', 'source', 'year', 'type', 'cited'],
      detailStrategy: 'web',
    }),
    createOpenCliSourceEntry({
      sourceKey: 'gov-policy.search',
      source: 'gov-policy',
      description: 'China government policy document search',
      contentType: 'policy',
      command: ['gov-policy', 'search'],
      detailStrategy: 'web',
    }),
    createOpenCliSourceEntry({
      sourceKey: 'gov-law.search',
      source: 'gov-law',
      description: 'China law and regulation database search',
      contentType: 'policy',
      command: ['gov-law', 'search'],
    }),
    createOpenCliSourceEntry({
      sourceKey: 'sinafinance.news',
      source: 'sinafinance',
      description: 'Sina Finance 24/7 news feed',
      contentType: 'article',
      command: ['sinafinance', 'news'],
      keywordMode: 'none',
    }),
    createOpenCliSourceEntry({
      sourceKey: 'eastmoney.kuaixun',
      source: 'eastmoney',
      description: 'Eastmoney 24/7 financial news flash',
      contentType: 'article',
      command: ['eastmoney', 'kuaixun'],
      keywordMode: 'none',
    }),
    createOpenCliSourceEntry({
      sourceKey: 'xueqiu.search',
      source: 'xueqiu',
      description: 'Xueqiu stock and company search',
      contentType: 'finance',
      command: ['xueqiu', 'search'],
      detailStrategy: 'xueqiu',
    }),
    createOpenCliSourceEntry({
      sourceKey: 'weread.search',
      source: 'weread',
      description: 'WeRead book search',
      contentType: 'book',
      command: ['weread', 'search'],
      detailStrategy: 'weread',
    }),
    createOpenCliSourceEntry({
      sourceKey: 'zsxq.search',
      source: 'zsxq',
      description: 'Zsxq knowledge community content search',
      contentType: 'discussion',
      command: ['zsxq', 'search'],
      detailStrategy: 'zsxq',
    }),
  ]
}

function buildCatalogEntries() {
  return [
    {
      sourceKey: '36kr.search',
      source: '36kr',
      description: '36kr 科技与创业资讯',
      contentType: 'article',
      supportsDetail: true,
      buildDiscoveryCommands({ keywords, discoveryLimit }) {
        return keywords.map((keyword) =>
          buildDiscoveryCommand({
            source: '36kr',
            sourceKey: '36kr.search',
            keyword,
            contentType: 'article',
            argv: ['opencli', '36kr', 'search', keyword, '--limit', String(discoveryLimit), '-f', 'json'],
          })
        )
      },
      parseDiscoveryOutput(commandRun) {
        const rows = parseJsonOutput(commandRun.stdout)
        return Array.isArray(rows) ? rows.map((row) => to36KrCandidate(row, commandRun)) : []
      },
      buildDetailCommands(candidate) {
        return [
          buildDetailCommand({
            source: '36kr',
            sourceKey: '36kr.article',
            candidateId: candidate.candidateId,
            targetRef: candidate.url,
            contentType: 'article',
            argv: ['opencli', '36kr', 'article', candidate.url, '-f', 'json'],
          }),
        ]
      },
      normalizeItem({ taskId, candidate, detailRuns, createItemId }) {
        const detail = kvArrayToObject(parseJsonOutput(detailRuns[0]?.stdout ?? '[]'))

        return {
          itemId: createItemId(),
          taskId,
          source: '36kr',
          sourceKey: candidate.sourceKey,
          contentType: 'article',
          title: detail.title ?? candidate.title,
          url: detail.url ?? candidate.url,
          author: detail.author ?? null,
          publishedAt: detail.date ?? candidate.publishedAt,
          snippet: candidate.snippet,
          articleContent: detail.body ?? null,
          transcript: null,
          metadata: {
            rank: candidate.rank,
          },
          discoveryCommandId: candidate.discoveryCommandId,
          detailCommandIds: detailRuns.map((detailRun) => detailRun.commandId),
          detailStatus: detail.body ? 'succeeded' : 'missing',
          rawRefs: {
            candidate: candidate.raw,
          },
        }
      },
    },
    {
      sourceKey: 'youtube.search',
      source: 'youtube',
      description: 'YouTube 视频搜索',
      contentType: 'video',
      supportsDetail: true,
      buildDiscoveryCommands({ keywords, discoveryLimit }) {
        return keywords.map((keyword) =>
          buildDiscoveryCommand({
            source: 'youtube',
            sourceKey: 'youtube.search',
            keyword,
            contentType: 'video',
            argv: [
              'opencli',
              'youtube',
              'search',
              keyword,
              '--limit',
              String(discoveryLimit),
              '-f',
              'json',
            ],
          })
        )
      },
      parseDiscoveryOutput(commandRun) {
        const rows = parseJsonOutput(commandRun.stdout)
        return Array.isArray(rows)
          ? rows.map((row) => ({
              candidateId: `cand_${crypto.randomUUID().slice(0, 8)}`,
              source: 'youtube',
              sourceKey: commandRun.sourceKey,
              contentType: 'video',
              title: row.title,
              url: row.url,
              snippet: row.channel ?? null,
              rank: row.rank ?? null,
              publishedAt: row.published ?? null,
              dedupeKey: row.url,
              discoveryCommandId: commandRun.commandId,
              raw: row,
            }))
          : []
      },
      buildDetailCommands(candidate) {
        return [
          buildDetailCommand({
            source: 'youtube',
            sourceKey: 'youtube.video',
            candidateId: candidate.candidateId,
            targetRef: candidate.url,
            contentType: 'video',
            argv: ['opencli', 'youtube', 'video', candidate.url, '-f', 'json'],
          }),
          buildDetailCommand({
            source: 'youtube',
            sourceKey: 'youtube.transcript',
            candidateId: candidate.candidateId,
            targetRef: candidate.url,
            contentType: 'video',
            argv: ['opencli', 'youtube', 'transcript', candidate.url, '-f', 'json'],
          }),
        ]
      },
      normalizeItem({ taskId, candidate, detailRuns, createItemId }) {
        const details = Object.fromEntries(
          detailRuns.map((detailRun) => [detailRun.sourceKey, kvArrayToObject(parseJsonOutput(detailRun.stdout))])
        )
        const transcriptDetail = details['youtube.transcript'] ?? {}
        const videoDetail = details['youtube.video'] ?? {}

        return {
          itemId: createItemId(),
          taskId,
          source: 'youtube',
          sourceKey: candidate.sourceKey,
          contentType: 'video',
          title: videoDetail.title ?? candidate.title,
          url: videoDetail.url ?? candidate.url,
          author: videoDetail.channel ?? candidate.snippet,
          publishedAt: videoDetail.published ?? candidate.publishedAt,
          snippet: candidate.snippet,
          articleContent: videoDetail.description ?? null,
          transcript: transcriptDetail.transcript ?? transcriptDetail.content ?? null,
          metadata: videoDetail,
          discoveryCommandId: candidate.discoveryCommandId,
          detailCommandIds: detailRuns.map((detailRun) => detailRun.commandId),
          detailStatus:
            transcriptDetail.transcript || videoDetail.description ? 'succeeded' : 'missing',
          rawRefs: {
            candidate: candidate.raw,
          },
        }
      },
    },
    {
      sourceKey: 'arxiv.search',
      source: 'arxiv',
      description: 'arXiv 学术论文搜索',
      contentType: 'paper',
      supportsDetail: true,
      buildDiscoveryCommands({ keywords, discoveryLimit }) {
        return keywords.map((keyword) =>
          buildDiscoveryCommand({
            source: 'arxiv',
            sourceKey: 'arxiv.search',
            keyword,
            contentType: 'paper',
            argv: [
              'opencli',
              'arxiv',
              'search',
              keyword,
              '--limit',
              clampArxivLimit(discoveryLimit),
              '-f',
              'json',
            ],
          })
        )
      },
      parseDiscoveryOutput(commandRun) {
        const rows = parseJsonOutput(commandRun.stdout)

        return Array.isArray(rows)
          ? rows.map((row) => {
              const paperId = row.id ?? extractArxivPaperId(row.url)
              const url = row.url ?? (paperId ? `https://arxiv.org/abs/${paperId}` : null)

              return {
                candidateId: `cand_${crypto.randomUUID().slice(0, 8)}`,
                source: 'arxiv',
                sourceKey: commandRun.sourceKey,
                contentType: 'paper',
                title: row.title,
                url,
                snippet: row.authors ?? null,
                rank: row.rank ?? null,
                publishedAt: row.published ?? null,
                dedupeKey: url ?? paperId ?? row.title,
                discoveryCommandId: commandRun.commandId,
                raw: row,
              }
            })
          : []
      },
      buildDetailCommands(candidate) {
        const paperId = candidate.raw?.id ?? extractArxivPaperId(candidate.url)

        if (!paperId) {
          return []
        }

        return [
          buildDetailCommand({
            source: 'arxiv',
            sourceKey: 'arxiv.paper',
            candidateId: candidate.candidateId,
            targetRef: paperId,
            contentType: 'paper',
            argv: ['opencli', 'arxiv', 'paper', paperId, '-f', 'json'],
          }),
        ]
      },
      normalizeItem({ taskId, candidate, detailRuns, createItemId }) {
        const detail = detailRuns[0] ? firstObjectPayload(detailRuns[0].stdout) : {}

        return {
          itemId: createItemId(),
          taskId,
          source: 'arxiv',
          sourceKey: candidate.sourceKey,
          contentType: 'paper',
          title: detail.title ?? candidate.title,
          url: detail.url ?? candidate.url,
          author: detail.authors ?? candidate.snippet,
          publishedAt: detail.published ?? candidate.publishedAt,
          snippet: candidate.snippet,
          articleContent: detail.abstract ?? null,
          transcript: null,
          metadata: {
            id: detail.id ?? candidate.raw?.id ?? null,
          },
          discoveryCommandId: candidate.discoveryCommandId,
          detailCommandIds: detailRuns.map((detailRun) => detailRun.commandId),
          detailStatus: detail.abstract ? 'succeeded' : 'missing',
          rawRefs: {
            candidate: candidate.raw,
          },
        }
      },
    },
    {
      sourceKey: 'zhihu.search',
      source: 'zhihu',
      description: '知乎问题与回答搜索',
      contentType: 'discussion',
      supportsDetail: true,
      buildDiscoveryCommands({ keywords, discoveryLimit }) {
        return keywords.map((keyword) =>
          buildDiscoveryCommand({
            source: 'zhihu',
            sourceKey: 'zhihu.search',
            keyword,
            contentType: 'discussion',
            argv: ['opencli', 'zhihu', 'search', keyword, '--limit', String(discoveryLimit), '-f', 'json'],
          })
        )
      },
      parseDiscoveryOutput(commandRun) {
        const rows = parseJsonOutput(commandRun.stdout)
        return Array.isArray(rows)
          ? rows.map((row) => ({
              candidateId: `cand_${crypto.randomUUID().slice(0, 8)}`,
              source: 'zhihu',
              sourceKey: commandRun.sourceKey,
              contentType: 'discussion',
              title: row.title,
              url: row.url,
              snippet: row.author ?? null,
              rank: row.rank ?? null,
              publishedAt: null,
              dedupeKey: row.url,
              discoveryCommandId: commandRun.commandId,
              raw: row,
            }))
          : []
      },
      buildDetailCommands(candidate) {
        const questionId = extractZhihuQuestionId(candidate.url)

        if (isZhihuArticleUrl(candidate.url)) {
          return [
            buildDetailCommand({
              source: 'zhihu',
              sourceKey: 'zhihu.article',
              candidateId: candidate.candidateId,
              targetRef: candidate.url,
              contentType: 'discussion',
              argv: [
                'opencli',
                'zhihu',
                'download',
                '--url',
                candidate.url,
                '--download-images',
                'false',
                '-f',
                'json',
              ],
              captureSavedMarkdown: true,
              timeoutMs: 60000,
            }),
          ]
        }

        if (!questionId) {
          return []
        }

        return [
          buildDetailCommand({
            source: 'zhihu',
            sourceKey: 'zhihu.question',
            candidateId: candidate.candidateId,
            targetRef: questionId,
            contentType: 'discussion',
            argv: ['opencli', 'zhihu', 'question', questionId, '--limit', '5', '-f', 'json'],
          }),
        ]
      },
      normalizeItem({ taskId, candidate, detailRuns, createItemId }) {
        const detailRun = detailRuns[0] ?? null
        const isArticle = detailRun?.sourceKey === 'zhihu.article'
        const answers = detailRun && !isArticle ? parseJsonOutput(detailRun.stdout) : []
        const articleContent = isArticle
          ? extractMarkdownFromWebReadRun(detailRun)
          : Array.isArray(answers)
            ? answers.map((row) => row.content).filter(Boolean).join('\n\n')
            : null

        return {
          itemId: createItemId(),
          taskId,
          source: 'zhihu',
          sourceKey: candidate.sourceKey,
          contentType: 'discussion',
          title: candidate.title,
          url: candidate.url,
          author: candidate.snippet,
          publishedAt: null,
          snippet: candidate.snippet,
          articleContent,
          transcript: null,
          metadata: {
            answerCount: Array.isArray(answers) ? answers.length : 0,
            detail: isArticle ? normalizeWebReadMetadata(detailRun) : {},
          },
          discoveryCommandId: candidate.discoveryCommandId,
          detailCommandIds: detailRuns.map((detailRun) => detailRun.commandId),
          detailStatus: articleContent ? 'succeeded' : 'missing',
          rawRefs: {
            candidate: candidate.raw,
          },
        }
      },
    },
    {
      sourceKey: 'weibo.search',
      source: 'weibo',
      description: '微博搜索与单条内容详情',
      contentType: 'post',
      supportsDetail: true,
      buildDiscoveryCommands({ keywords, discoveryLimit }) {
        return keywords.map((keyword) =>
          buildDiscoveryCommand({
            source: 'weibo',
            sourceKey: 'weibo.search',
            keyword,
            contentType: 'post',
            argv: ['opencli', 'weibo', 'search', keyword, '--limit', String(discoveryLimit), '-f', 'json'],
          })
        )
      },
      parseDiscoveryOutput(commandRun) {
        const rows = parseJsonOutput(commandRun.stdout)
        return Array.isArray(rows)
          ? rows.map((row) => ({
              candidateId: `cand_${crypto.randomUUID().slice(0, 8)}`,
              source: 'weibo',
              sourceKey: commandRun.sourceKey,
              contentType: 'post',
              title: row.title,
              url: row.url,
              snippet: row.author ?? null,
              rank: row.rank ?? null,
              publishedAt: row.time ?? null,
              dedupeKey: row.url,
              discoveryCommandId: commandRun.commandId,
              raw: row,
            }))
          : []
      },
      buildDetailCommands(candidate) {
        const postId = extractWeiboPostId(candidate.url)

        if (!postId) {
          return []
        }

        return [
          buildDetailCommand({
            source: 'weibo',
            sourceKey: 'weibo.post',
            candidateId: candidate.candidateId,
            targetRef: postId,
            contentType: 'post',
            argv: ['opencli', 'weibo', 'post', postId, '-f', 'json'],
          }),
        ]
      },
      normalizeItem({ taskId, candidate, detailRuns, createItemId }) {
        const detail = kvArrayToObject(detailRuns[0] ? parseJsonOutput(detailRuns[0].stdout) : [])

        return {
          itemId: createItemId(),
          taskId,
          source: 'weibo',
          sourceKey: candidate.sourceKey,
          contentType: 'post',
          title: detail.title ?? candidate.title,
          url: detail.url ?? candidate.url,
          author: detail.author ?? candidate.snippet,
          publishedAt: detail.time ?? candidate.publishedAt,
          snippet: candidate.snippet,
          articleContent: detail.content ?? detail.text ?? null,
          transcript: null,
          metadata: detail,
          discoveryCommandId: candidate.discoveryCommandId,
          detailCommandIds: detailRuns.map((detailRun) => detailRun.commandId),
          detailStatus: detail.content || detail.text ? 'succeeded' : 'missing',
          rawRefs: {
            candidate: candidate.raw,
          },
        }
      },
    },
    {
      sourceKey: 'xiaohongshu.search',
      source: 'xiaohongshu',
      description: '小红书笔记搜索与正文详情',
      contentType: 'note',
      supportsDetail: true,
      buildDiscoveryCommands({ keywords, discoveryLimit }) {
        return keywords.map((keyword) =>
          buildDiscoveryCommand({
            source: 'xiaohongshu',
            sourceKey: 'xiaohongshu.search',
            keyword,
            contentType: 'note',
            argv: [
              'opencli',
              'xiaohongshu',
              'search',
              keyword,
              '--limit',
              String(discoveryLimit),
              '-f',
              'json',
            ],
          })
        )
      },
      parseDiscoveryOutput(commandRun) {
        const rows = parseJsonOutput(commandRun.stdout)
        return Array.isArray(rows)
          ? rows.map((row) => ({
              candidateId: `cand_${crypto.randomUUID().slice(0, 8)}`,
              source: 'xiaohongshu',
              sourceKey: commandRun.sourceKey,
              contentType: 'note',
              title: row.title,
              url: row.url,
              snippet: row.author ?? null,
              rank: row.rank ?? null,
              publishedAt: row.published_at ?? null,
              dedupeKey: row.url,
              discoveryCommandId: commandRun.commandId,
              raw: row,
            }))
          : []
      },
      buildDetailCommands(candidate) {
        const noteId = extractXiaohongshuNoteId(candidate.url) ?? candidate.url

        return [
          buildDetailCommand({
            source: 'xiaohongshu',
            sourceKey: 'xiaohongshu.note',
            candidateId: candidate.candidateId,
            targetRef: noteId,
            contentType: 'note',
            argv: ['opencli', 'xiaohongshu', 'note', noteId, '-f', 'json'],
          }),
        ]
      },
      normalizeItem({ taskId, candidate, detailRuns, createItemId }) {
        const detail = kvArrayToObject(detailRuns[0] ? parseJsonOutput(detailRuns[0].stdout) : [])

        return {
          itemId: createItemId(),
          taskId,
          source: 'xiaohongshu',
          sourceKey: candidate.sourceKey,
          contentType: 'note',
          title: detail.title ?? candidate.title,
          url: detail.url ?? candidate.url,
          author: detail.author ?? candidate.snippet,
          publishedAt: detail.published_at ?? candidate.publishedAt,
          snippet: candidate.snippet,
          articleContent: detail.content ?? detail.body ?? null,
          transcript: null,
          metadata: detail,
          discoveryCommandId: candidate.discoveryCommandId,
          detailCommandIds: detailRuns.map((detailRun) => detailRun.commandId),
          detailStatus: detail.content || detail.body ? 'succeeded' : 'missing',
          rawRefs: {
            candidate: candidate.raw,
          },
        }
      },
    },
    ...buildOpenCliInformationEntries(),
  ]
}

export function createSourceCatalog() {
  const entries = buildCatalogEntries()
  const discoveryEntries = new Map(entries.map((entry) => [entry.sourceKey, entry]))
  const detailEntryToDiscovery = new Map(
    entries.flatMap((entry) => {
      const detailKeys = entry.buildDetailCommands({
        candidateId: 'candidate',
        url: 'https://example.com',
      }).map((command) => command.sourceKey)
      return detailKeys.map((sourceKey) => [sourceKey, entry])
    })
  )

  function getDiscoverySource(sourceKey) {
    return discoveryEntries.get(sourceKey) ?? null
  }

  function listDiscoverySources() {
    return entries.map((entry) => ({
      sourceKey: entry.sourceKey,
      source: entry.source,
      description: entry.description,
      contentType: entry.contentType,
      supportsDetail: entry.supportsDetail,
    }))
  }

  function buildDiscoveryCommands(plan) {
    return plan.sourcePlans.flatMap((sourcePlan) => {
      const entry = getDiscoverySource(sourcePlan.sourceKey)

      if (!entry) {
        return []
      }

      return entry.buildDiscoveryCommands(sourcePlan)
    })
  }

  function parseDiscoveryOutput(commandRun) {
    const entry = getDiscoverySource(commandRun.sourceKey)

    if (!entry) {
      return []
    }

    return entry.parseDiscoveryOutput(commandRun)
  }

  function buildDetailCommands(candidates) {
    return candidates.flatMap((candidate) => {
      const entry = getDiscoverySource(candidate.sourceKey)

      if (!entry) {
        return []
      }

      return entry.buildDetailCommands(candidate)
    })
  }

  function normalizeItems({ taskId, candidates, detailRuns, createItemId, errors }) {
    return candidates.map((candidate) => {
      const entry = getDiscoverySource(candidate.sourceKey)
      const candidateDetailRuns = detailRuns.filter(
        (detailRun) => detailRun.candidateId === candidate.candidateId && detailRun.status === 'succeeded'
      )

      if (!entry) {
        return {
          itemId: createItemId(),
          taskId,
          source: candidate.source,
          sourceKey: candidate.sourceKey,
          contentType: candidate.contentType,
          title: candidate.title,
          url: candidate.url,
          author: candidate.snippet,
          publishedAt: candidate.publishedAt,
          snippet: candidate.snippet,
          articleContent: null,
          transcript: null,
          metadata: {},
          discoveryCommandId: candidate.discoveryCommandId,
          detailCommandIds: [],
          detailStatus: 'missing',
          rawRefs: {
            candidate: candidate.raw,
          },
        }
      }

      try {
        const item = entry.normalizeItem({
          taskId,
          candidate,
          detailRuns: candidateDetailRuns,
          createItemId,
        })

        if (entry.supportsDetail && candidateDetailRuns.length === 0 && item.detailStatus === 'succeeded') {
          item.detailStatus = 'missing'
        }

        return item
      } catch (error) {
        errors.push({
          code: 'ITEM_NORMALIZE_FAILED',
          message: error.message,
          sourceKey: candidate.sourceKey,
          commandId: candidate.discoveryCommandId,
          createdAt: new Date().toISOString(),
        })

        return {
          itemId: createItemId(),
          taskId,
          source: candidate.source,
          sourceKey: candidate.sourceKey,
          contentType: candidate.contentType,
          title: candidate.title,
          url: candidate.url,
          author: candidate.snippet,
          publishedAt: candidate.publishedAt,
          snippet: candidate.snippet,
          articleContent: null,
          transcript: null,
          metadata: {},
          discoveryCommandId: candidate.discoveryCommandId,
          detailCommandIds: candidateDetailRuns.map((detailRun) => detailRun.commandId),
          detailStatus: 'missing',
          rawRefs: {
            candidate: candidate.raw,
          },
        }
      }
    })
  }

  return {
    buildDetailCommands,
    buildDiscoveryCommands,
    getDiscoverySource,
    listDiscoverySources,
    normalizeItems,
    parseDiscoveryOutput,
  }
}
