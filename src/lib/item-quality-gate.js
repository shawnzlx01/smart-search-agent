import { hasPrimaryWikiContent, pickPrimaryWikiContent } from './wiki-content.js'

const DEFAULT_MIN_CONTENT_CHARS = 20
const DEFAULT_MIN_RELEVANCE_SCORE = 0.4
const SEARCH_TERM_SYNONYMS = [
  ['ai agent', 'ai智能体', '智能体'],
  ['行业资讯', '行业动态', '行业新闻'],
  ['产品发布', '新品发布', '发布'],
  ['融资动态', '融资进展', '融资'],
]
const SEMANTIC_TERM_GROUPS = [
  ['ai agent', 'ai智能体', '智能体'],
  ['搜索', '检索', 'search', 'websearch', 'web search', 'search engine', '搜索引擎'],
  ['产品', '工具', '平台', 'product', 'products', 'tool', 'tools', 'platform', 'startup', 'startups'],
  ['市场', '赛道', '行业', 'market', 'markets', 'sector'],
  ['动态', '资讯', '新闻', '发布', '上线', 'latest', 'recent', 'launch', 'launches', 'release', 'news'],
  ['融资', '并购', 'funding', 'acquisition'],
  ['竞争', '格局', 'competition', 'competitive', 'moat'],
  ['增长', '热度', '趋势', 'growth', 'trend', 'trending'],
]
const DISCUSSION_CONTENT_TYPES = new Set(['discussion', 'post'])
const DISCUSSION_SOURCE_KEYS = new Set([
  'twitter.search',
  'weibo.search',
  'reddit.search',
  'hackernews.search',
  'zhihu.search',
  'jike.search',
  'linux-do.search',
  'v2ex.hot',
  'tieba.search',
  'bluesky.trending',
])

function normalizeText(value) {
  return String(value ?? '').trim().toLowerCase()
}

function normalizeUrl(value) {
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

function hasSearchOnlyContent(item, url) {
  return (
    normalizeText(item?.detailStatus) === 'search_only' &&
    Boolean(url) &&
    normalizeText(item?.snippet).length > 0
  )
}

function unique(values) {
  return [...new Set(values.filter(Boolean))]
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function expandSearchTermSynonyms(value) {
  const variants = [normalizeText(value)]

  for (const synonymGroup of SEARCH_TERM_SYNONYMS) {
    const nextVariants = [...variants]

    for (const variant of variants) {
      for (const term of synonymGroup) {
        const normalizedTerm = normalizeText(term)

        if (!variant.includes(normalizedTerm)) {
          continue
        }

        for (const synonym of synonymGroup) {
          nextVariants.push(
            variant.replace(new RegExp(escapeRegExp(normalizedTerm), 'g'), normalizeText(synonym))
          )
        }
      }
    }

    variants.splice(0, variants.length, ...unique(nextVariants))
  }

  return unique(variants)
}

function collectPlanKeywords({ query, plan }) {
  const planKeywords = Array.isArray(plan?.keywords) ? plan.keywords : []
  const sourceKeywords = Array.isArray(plan?.sourcePlans)
    ? plan.sourcePlans.flatMap((sourcePlan) =>
        Array.isArray(sourcePlan?.keywords) ? sourcePlan.keywords : []
      )
    : []

  return unique([query, plan?.focusTopic, ...planKeywords, ...sourceKeywords])
}

function collectFacetKeywords(plan) {
  const planKeywords = Array.isArray(plan?.keywords) ? plan.keywords : []
  const sourceKeywords = Array.isArray(plan?.sourcePlans)
    ? plan.sourcePlans.flatMap((sourcePlan) =>
        Array.isArray(sourcePlan?.keywords) ? sourcePlan.keywords : []
      )
    : []

  return unique([...planKeywords, ...sourceKeywords])
}

function hasDiscussionAspect(plan, sourceKey) {
  return Array.isArray(plan?.sourcePlans)
    ? plan.sourcePlans.some(
        (sourcePlan) =>
          sourcePlan?.sourceKey === sourceKey && sourcePlan?.aspectId === 'discussions'
      )
    : false
}

function isDiscussionLikeItem(item, plan) {
  const sourceKey = item?.sourceKey ?? ''
  const contentType = normalizeText(item?.contentType)

  return (
    DISCUSSION_CONTENT_TYPES.has(contentType) ||
    DISCUSSION_SOURCE_KEYS.has(sourceKey) ||
    hasDiscussionAspect(plan, sourceKey)
  )
}

function keywordMatches(keyword, haystack) {
  return expandSearchTermSynonyms(keyword).some((normalizedKeyword) =>
    normalizedKeywordMatches(normalizedKeyword, haystack)
  )
}

function normalizedKeywordMatches(normalizedKeyword, haystack) {
  if (!normalizedKeyword) {
    return false
  }

  if (haystack.includes(normalizedKeyword)) {
    return true
  }

  const tokens = normalizedKeyword
    .split(/[\s,，、:：/|]+/g)
    .map((token) => token.trim())
    .filter((token) => token.length >= 2)

  if (tokens.length === 0) {
    return false
  }

  if (tokens.every((token) => haystack.includes(token))) {
    return true
  }

  return semanticKeywordMatches(normalizedKeyword, haystack)
}

function groupMatches(group, text) {
  return group.some((term) => text.includes(normalizeText(term)))
}

function semanticKeywordMatches(normalizedKeyword, haystack) {
  const requiredGroups = SEMANTIC_TERM_GROUPS.filter((group) =>
    groupMatches(group, normalizedKeyword)
  )

  if (requiredGroups.length < 2) {
    return false
  }

  const coreGroup = SEMANTIC_TERM_GROUPS[0]

  if (requiredGroups.includes(coreGroup) && !groupMatches(coreGroup, haystack)) {
    return false
  }

  const matchedGroupCount = requiredGroups.filter((group) => groupMatches(group, haystack)).length
  const nonCoreRequiredCount = requiredGroups.filter((group) => group !== coreGroup).length
  const nonCoreMatchedCount = requiredGroups.filter(
    (group) => group !== coreGroup && groupMatches(group, haystack)
  ).length

  return (
    matchedGroupCount >= Math.min(requiredGroups.length, 4) ||
    nonCoreMatchedCount >= Math.min(nonCoreRequiredCount, 2)
  )
}

export function evaluateItemQuality({
  query,
  plan,
  item,
  seenUrls = new Set(),
  minContentChars = DEFAULT_MIN_CONTENT_CHARS,
  minRelevanceScore = DEFAULT_MIN_RELEVANCE_SCORE,
} = {}) {
  const reasons = []
  const qualityFlags = []
  const content = pickPrimaryWikiContent(item)
  const title = item?.title ?? ''
  const url = normalizeUrl(item?.url)
  const haystack = normalizeText([title, item?.snippet, content].filter(Boolean).join('\n'))
  const hasSubstantivePrimaryContent = hasPrimaryWikiContent(item) && content.trim().length >= minContentChars

  if (!hasSubstantivePrimaryContent && !hasSearchOnlyContent(item, url)) {
    reasons.push('PRIMARY_CONTENT_MISSING')
  }

  if (url && seenUrls.has(url)) {
    reasons.push('DUPLICATE_URL')
  }

  const keywords = collectPlanKeywords({ query, plan })
  const matchedKeywords = keywords.filter((keyword) => keywordMatches(keyword, haystack))
  const facetKeywords = collectFacetKeywords(plan)
  const hasCoreTopicMatch = keywordMatches(plan?.focusTopic ?? query, haystack)
  const hasFacetMatch = facetKeywords.some((keyword) => keywordMatches(keyword, haystack))
  const keywordRelevanceScore = keywords.length === 0 ? 1 : matchedKeywords.length / keywords.length
  const allowCoreTopicOnly =
    hasCoreTopicMatch && hasSubstantivePrimaryContent && isDiscussionLikeItem(item, plan)
  const relevanceScore =
    hasCoreTopicMatch && (hasFacetMatch || allowCoreTopicOnly)
      ? Math.max(keywordRelevanceScore, minRelevanceScore)
      : keywordRelevanceScore

  if (relevanceScore < minRelevanceScore) {
    qualityFlags.push('LOW_RELEVANCE')
  }

  const accepted = reasons.length === 0

  return {
    itemId: item?.itemId ?? null,
    decision: accepted ? 'accept' : 'reject',
    accepted,
    score: Number(relevanceScore.toFixed(3)),
    reasons,
    qualityFlags,
    matchedKeywords,
    contentLength: content.length,
    url,
  }
}
