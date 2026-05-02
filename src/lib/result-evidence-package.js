import { pickPrimaryWikiContent } from './wiki-content.js'

const DEFAULT_MAX_REPRESENTATIVE_ITEMS = 12
const DEFAULT_MAX_CONTENT_PREVIEW_CHARS = 800
const MAX_COVERAGE_REPRESENTATIVE_IDS = 3

function normalizeText(value) {
  return String(value ?? '').trim().replace(/\s+/g, ' ').toLowerCase()
}

function canonicalizeText(value) {
  return String(value ?? '').trim().replace(/\s+/g, ' ')
}

function uniqueByNormalized(values) {
  const seen = new Set()
  const uniqueValues = []

  for (const value of values) {
    const canonicalValue = canonicalizeText(value)
    const normalizedValue = normalizeText(canonicalValue)

    if (!normalizedValue || seen.has(normalizedValue)) {
      continue
    }

    seen.add(normalizedValue)
    uniqueValues.push(canonicalValue)
  }

  return uniqueValues
}

function countBy(items, pickKey) {
  return items.reduce((counts, item) => {
    const key = pickKey(item) ?? 'unknown'
    counts[key] = (counts[key] ?? 0) + 1
    return counts
  }, {})
}

function isDiscoveryError(error) {
  return error?.phase === 'discovery' || String(error?.code ?? '').startsWith('DISCOVERY_')
}

function isDetailError(error) {
  return error?.phase === 'detail' || String(error?.code ?? '').startsWith('DETAIL_')
}

function isPlannerError(error) {
  const code = String(error?.code ?? '')
  return code.startsWith('PLAN_') || code.startsWith('PLANNER_') || code.startsWith('EVALUATOR_')
}

function isValidatorError(error) {
  return String(error?.code ?? '').startsWith('RESULT_VALIDATOR_')
}

function collectAspects({ plan }) {
  const planKeywords = Array.isArray(plan?.keywords) ? plan.keywords : []
  const sourceKeywords = Array.isArray(plan?.sourcePlans)
    ? plan.sourcePlans.flatMap((sourcePlan) =>
        Array.isArray(sourcePlan?.keywords) ? sourcePlan.keywords : []
      )
    : []
  const aspects = uniqueByNormalized([...planKeywords, ...sourceKeywords])
  const focusTopic = canonicalizeText(plan?.focusTopic)
  const normalizedFocusTopic = normalizeText(focusTopic)

  if (!normalizedFocusTopic) {
    return aspects
  }

  const focusTopicIndex = aspects.findIndex((aspect) => normalizeText(aspect) === normalizedFocusTopic)

  if (focusTopicIndex === -1) {
    return [...aspects, focusTopic]
  }

  return aspects.map((aspect, index) => (index === focusTopicIndex ? focusTopic : aspect))
}

function aspectMatchesItem(aspect, item) {
  const normalizedAspect = normalizeText(aspect)

  if (!normalizedAspect) {
    return false
  }

  const haystack = normalizeText(
    [item?.title, item?.snippet, pickPrimaryWikiContent(item)].filter(Boolean).join('\n')
  )

  if (haystack.includes(normalizedAspect)) {
    return true
  }

  const tokens = normalizedAspect
    .split(/[\s,，、:：/|]+/g)
    .map((token) => token.trim())
    .filter((token) => token.length >= 2)

  return tokens.length > 0 && tokens.every((token) => haystack.includes(token))
}

function getLimit(value, fallback) {
  return Number.isInteger(value) && value > 0 ? value : fallback
}

function assignEvidenceIds(items) {
  const usedIds = new Set(items.map((item) => item?.itemId).filter(Boolean))
  let fallbackIdCounter = 1

  return items.map((item) => {
    if (item?.itemId) {
      return {
        ...item,
        evidenceId: item.itemId,
      }
    }

    let evidenceId = `item_${fallbackIdCounter}`
    fallbackIdCounter += 1

    while (usedIds.has(evidenceId)) {
      evidenceId = `item_${fallbackIdCounter}`
      fallbackIdCounter += 1
    }

    usedIds.add(evidenceId)

    return {
      ...item,
      evidenceId,
    }
  })
}

function scoreRepresentativeItem(item, matchedAspects) {
  const contentLength = pickPrimaryWikiContent(item).length
  const detailBonus = item?.detailStatus === 'succeeded' ? 1 : 0
  const freshnessBonus = Number.isNaN(Date.parse(item?.publishedAt ?? '')) ? 0 : 1

  return (
    matchedAspects.length * 10 +
    detailBonus * 3 +
    freshnessBonus +
    Math.min(contentLength / 1000, 5)
  )
}

function compareRepresentativeCandidates(left, right, selectedSourceKeys) {
  const leftSourceIsNew = !selectedSourceKeys.has(left.item.sourceKey ?? left.item.source)
  const rightSourceIsNew = !selectedSourceKeys.has(right.item.sourceKey ?? right.item.source)

  if (leftSourceIsNew !== rightSourceIsNew) {
    return leftSourceIsNew ? -1 : 1
  }

  if (left.matchedAspects.length !== right.matchedAspects.length) {
    return left.matchedAspects.length - right.matchedAspects.length
  }

  return right.score - left.score
}

function selectRepresentativeItems(scoredItems, coverageMatrix, representativeLimit) {
  const selected = []
  const selectedIds = new Set()
  const selectedSourceKeys = new Set()
  const representedAspects = new Set()

  for (const coverageEntry of coverageMatrix) {
    if (
      coverageEntry.matchedItemCount === 0 ||
      representedAspects.has(coverageEntry.aspect) ||
      selected.length >= representativeLimit
    ) {
      continue
    }

    const nextItem = scoredItems
      .filter((item) => {
        return (
          !selectedIds.has(item.item.evidenceId) &&
          item.matchedAspects.includes(coverageEntry.aspect)
        )
      })
      .sort((left, right) =>
        compareRepresentativeCandidates(left, right, selectedSourceKeys)
      )
      .at(0)

    if (!nextItem) {
      continue
    }

    selected.push(nextItem)
    selectedIds.add(nextItem.item.evidenceId)
    selectedSourceKeys.add(nextItem.item.sourceKey ?? nextItem.item.source)
    representedAspects.add(coverageEntry.aspect)
  }

  for (const scoredItem of scoredItems) {
    if (selected.length >= representativeLimit) {
      break
    }

    if (selectedIds.has(scoredItem.item.evidenceId)) {
      continue
    }

    selected.push(scoredItem)
    selectedIds.add(scoredItem.item.evidenceId)
  }

  return selected
}

export function buildResultEvidencePackage({
  query,
  plan,
  acceptedItems = [],
  rejectedItems = [],
  errors = [],
  maxRepresentativeItems = DEFAULT_MAX_REPRESENTATIVE_ITEMS,
  maxContentPreviewChars = DEFAULT_MAX_CONTENT_PREVIEW_CHARS,
} = {}) {
  const items = assignEvidenceIds(Array.isArray(acceptedItems) ? acceptedItems : [])
  const rejected = Array.isArray(rejectedItems) ? rejectedItems : []
  const crawlErrors = Array.isArray(errors) ? errors : []
  const aspects = collectAspects({ plan })
  const previewLimit = getLimit(maxContentPreviewChars, DEFAULT_MAX_CONTENT_PREVIEW_CHARS)
  const representativeLimit = getLimit(maxRepresentativeItems, DEFAULT_MAX_REPRESENTATIVE_ITEMS)
  const coverageMatrix = aspects.map((aspect) => {
    const matchedItems = items.filter((item) => aspectMatchesItem(aspect, item))

    return {
      aspect,
      matchedItemCount: matchedItems.length,
      representativeItemIds: matchedItems
        .slice(0, MAX_COVERAGE_REPRESENTATIVE_IDS)
        .map((item) => item.evidenceId),
    }
  })

  const scoredItems = items
    .map((item) => {
      const matchedAspects = aspects.filter((aspect) => aspectMatchesItem(aspect, item))

      return {
        item,
        matchedAspects,
        score: scoreRepresentativeItem(item, matchedAspects),
      }
    })
    .sort((left, right) => right.score - left.score)

  const representativeItems = selectRepresentativeItems(
    scoredItems,
    coverageMatrix,
    representativeLimit
  )
    .map(({ item, matchedAspects }) => ({
      itemId: item.evidenceId,
      source: item.source,
      sourceKey: item.sourceKey,
      contentType: item.contentType,
      title: item.title,
      url: item.url,
      publishedAt: item.publishedAt ?? null,
      detailStatus: item.detailStatus ?? null,
      matchedAspects,
      contentPreview: pickPrimaryWikiContent(item).slice(0, previewLimit),
    }))

  return {
    query,
    plan,
    roundStats: {
      acceptedItemCount: items.length,
      rejectedItemCount: rejected.length,
      crawlErrorCount: crawlErrors.filter((error) => isDiscoveryError(error) || isDetailError(error)).length,
      discoveryErrorCount: crawlErrors.filter(isDiscoveryError).length,
      detailErrorCount: crawlErrors.filter(isDetailError).length,
      plannerErrorCount: crawlErrors.filter(isPlannerError).length,
      validatorErrorCount: crawlErrors.filter(isValidatorError).length,
      errorCodeCounts: countBy(crawlErrors, (error) => error?.code),
      sourceCounts: countBy(items, (item) => item.sourceKey ?? item.source),
      contentTypeCounts: countBy(items, (item) => item.contentType),
      rejectionReasonCounts: countBy(
        rejected.flatMap((item) =>
          Array.isArray(item?.reasons) ? item.reasons.map((reason) => ({ reason })) : []
        ),
        (item) => item.reason
      ),
    },
    coverageMatrix,
    representativeItems,
    knownGaps: coverageMatrix
      .filter((entry) => entry.matchedItemCount === 0)
      .map((entry) => `${entry.aspect} 缺少有效证据`),
  }
}
