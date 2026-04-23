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

function buildDetailCommand({ source, sourceKey, argv, candidateId, targetRef, contentType }) {
  return {
    source,
    sourceKey,
    argv,
    candidateId,
    targetRef,
    contentType,
    timeoutMs: 45000,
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

function firstObjectPayload(text) {
  const payload = parseJsonOutput(text)

  if (Array.isArray(payload)) {
    return payload[0] ?? {}
  }

  return payload ?? {}
}

function clampArxivLimit(discoveryLimit) {
  return String(Math.min(Number(discoveryLimit) || 10, 25))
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
        const answers = detailRuns[0] ? parseJsonOutput(detailRuns[0].stdout) : []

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
          articleContent: Array.isArray(answers)
            ? answers.map((row) => row.content).filter(Boolean).join('\n\n')
            : null,
          transcript: null,
          metadata: {
            answerCount: Array.isArray(answers) ? answers.length : 0,
          },
          discoveryCommandId: candidate.discoveryCommandId,
          detailCommandIds: detailRuns.map((detailRun) => detailRun.commandId),
          detailStatus: Array.isArray(answers) && answers.length > 0 ? 'succeeded' : 'missing',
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

        if (candidateDetailRuns.length === 0 && item.detailStatus === 'succeeded') {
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
