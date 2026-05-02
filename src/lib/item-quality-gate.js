import { hasPrimaryWikiContent, pickPrimaryWikiContent } from './wiki-content.js'

const DEFAULT_MIN_CONTENT_CHARS = 20
const DEFAULT_MIN_RELEVANCE_SCORE = 0.25
const SEARCH_TERM_SYNONYMS = [
  ['ai agent', 'ai智能体', '智能体'],
  ['行业资讯', '行业动态', '行业新闻'],
  ['产品发布', '新品发布', '发布'],
  ['融资动态', '融资进展', '融资'],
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
  return String(value ?? '').trim()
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

  return tokens.every((token) => haystack.includes(token))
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
  const content = pickPrimaryWikiContent(item)
  const title = item?.title ?? ''
  const url = normalizeUrl(item?.url)
  const haystack = normalizeText([title, item?.snippet, content].filter(Boolean).join('\n'))

  if (!hasPrimaryWikiContent(item) || content.trim().length < minContentChars) {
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
  const hasSubstantivePrimaryContent = hasPrimaryWikiContent(item) && content.trim().length >= minContentChars
  const allowCoreTopicOnly =
    hasCoreTopicMatch && hasSubstantivePrimaryContent && isDiscussionLikeItem(item, plan)
  const relevanceScore = hasCoreTopicMatch && (hasFacetMatch || allowCoreTopicOnly)
    ? Math.max(keywordRelevanceScore, minRelevanceScore)
    : keywordRelevanceScore

  if (relevanceScore < minRelevanceScore) {
    reasons.push('LOW_RELEVANCE')
  }

  const accepted = reasons.length === 0

  return {
    itemId: item?.itemId ?? null,
    decision: accepted ? 'accept' : 'reject',
    accepted,
    score: Number(relevanceScore.toFixed(3)),
    reasons,
    matchedKeywords,
    contentLength: content.length,
    url,
  }
}
