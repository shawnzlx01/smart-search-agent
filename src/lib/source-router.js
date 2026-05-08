const DEFAULT_SOURCE_KEYS_BY_CONTENT_TYPE = {
  product: ['producthunt.posts', 'producthunt.today'],
  article: [
    'google-news.search',
    'google.search',
    'medium.search',
    'substack.search',
    '36kr.search',
    'reuters.search',
  ],
  discussion: [
    'hackernews.search',
    'reddit.search',
    'zhihu.search',
    'linux-do.search',
    'v2ex.hot',
    'tieba.search',
  ],
  post: ['twitter.search', 'jike.search', 'weibo.search', 'bluesky.trending'],
  trend: ['google-trends.daily', 'bluesky.trending'],
  paper: ['arxiv.search', 'google-scholar.search', 'baidu-scholar.search', 'cnki.search'],
  video: ['youtube.search', 'bilibili.search'],
  webpage: ['google.search'],
}

function unique(values) {
  return [...new Set(values.filter(Boolean))]
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function listAvailableSources(sourceCatalog) {
  return sourceCatalog?.listDiscoverySources?.() ?? []
}

function collectAvailableSourceKeys(sourceCatalog) {
  return new Set(listAvailableSources(sourceCatalog).map((source) => source.sourceKey))
}

function collectAspectSourceKeys(aspect, availableSourceKeys) {
  const contentTypes = Array.isArray(aspect?.contentTypes) ? aspect.contentTypes : []
  const sourceKeys = contentTypes.flatMap((contentType) => {
    const configuredSourceKeys = DEFAULT_SOURCE_KEYS_BY_CONTENT_TYPE[contentType] ?? []

    return configuredSourceKeys.filter((sourceKey) => availableSourceKeys.has(sourceKey))
  })

  return unique(sourceKeys)
}

function normalizeToken(value) {
  return String(value ?? '').trim().toLowerCase()
}

function asciiTokenMatches(text, token) {
  return new RegExp(`(^|[^a-z0-9_.-])${escapeRegExp(token)}s?([^a-z0-9_.-]|$)`).test(text)
}

function textMentionsToken(text, token) {
  if (!token) {
    return false
  }

  return /^[a-z0-9-]+$/.test(token) ? asciiTokenMatches(text, token) : text.includes(token)
}

function collectAspectTokens(aspect) {
  return unique([
    normalizeToken(aspect?.id),
    normalizeToken(aspect?.label),
    ...(Array.isArray(aspect?.contentTypes) ? aspect.contentTypes.map(normalizeToken) : []),
  ])
}

function explicitDimensionAdviceTargetsAspect(text, aspect) {
  if (!text.includes('维度') && !text.includes('dimension')) {
    return null
  }

  return collectAspectTokens(aspect).some(
    (token) =>
      text.includes(`${token} 维度`) ||
      text.includes(`${token}维度`) ||
      text.includes(`${token} dimension`)
  )
}

function sourceAdviceTargetsAspect(entry, aspect, aspects) {
  const text = normalizeToken(entry)
  const explicitMatch = explicitDimensionAdviceTargetsAspect(text, aspect)

  if (explicitMatch !== null) {
    return explicitMatch
  }

  const aspectTokens = collectAspectTokens(aspect)

  if (aspectTokens.some((token) => textMentionsToken(text, token))) {
    return true
  }

  const mentionsAnotherAspect = aspects.some((candidate) =>
    collectAspectTokens(candidate).some((token) => textMentionsToken(text, token))
  )

  return !mentionsAnotherAspect
}

function extractAdvisedSourceKeys({ feedback, aspect, aspects, availableSourceKeys }) {
  const retryTargets = Array.isArray(feedback?.retryTargets) ? feedback.retryTargets : []
  const matchingTargets = retryTargets.filter(
    (target) => target?.type === 'source' && (!target.aspectId || target.aspectId === aspect?.id)
  )
  const sourceAdvice = Array.isArray(feedback?.sourceAdvice) ? feedback.sourceAdvice : []
  const adviceEntries = [
    ...matchingTargets.flatMap((target) => target.advice ?? []),
    ...sourceAdvice.filter((entry) => sourceAdviceTargetsAspect(entry, aspect, aspects)),
  ].map((entry) => String(entry ?? ''))

  return unique(
    [...availableSourceKeys].filter((sourceKey) =>
      adviceEntries.some((entry) => entry.includes(sourceKey))
    )
  )
}

export function routeSourcesForIntentPlan({ intentPlan, sourceCatalog, feedback = null } = {}) {
  const aspects = Array.isArray(intentPlan?.aspects) ? intentPlan.aspects : []
  const availableSourceKeys = collectAvailableSourceKeys(sourceCatalog)

  return {
    focusTopic: intentPlan?.focusTopic ?? null,
    aspectRoutes: aspects.map((aspect) => {
      const advisedSourceKeys = extractAdvisedSourceKeys({
        feedback,
        aspect,
        aspects,
        availableSourceKeys,
      })
      const defaultSourceKeys = collectAspectSourceKeys(aspect, availableSourceKeys)

      return {
        aspectId: aspect.id,
        label: aspect.label ?? aspect.id,
        contentTypes: Array.isArray(aspect.contentTypes) ? aspect.contentTypes : [],
        keywords: Array.isArray(aspect.keywords) ? aspect.keywords : [],
        sourceKeys: unique([...advisedSourceKeys, ...defaultSourceKeys]),
      }
    }),
  }
}
