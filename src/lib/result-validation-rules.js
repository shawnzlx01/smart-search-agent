import { hasPrimaryWikiContent } from './wiki-content.js'

function countBySource(items) {
  return items.reduce((accumulator, item) => {
    const key = item.sourceKey ?? item.source ?? 'unknown'
    accumulator.set(key, (accumulator.get(key) ?? 0) + 1)
    return accumulator
  }, new Map())
}

function countDuplicateUrls(items) {
  const seenUrls = new Set()
  let duplicateCount = 0

  for (const item of items) {
    const url = typeof item?.url === 'string' ? item.url.trim() : ''

    if (!url) {
      continue
    }

    if (seenUrls.has(url)) {
      duplicateCount += 1
      continue
    }

    seenUrls.add(url)
  }

  return duplicateCount
}

export function evaluateResultValidationRules({
  items,
  minPrimaryContentCount = 2,
  minUniqueSourceCount = 1,
  maxDuplicateRatio = 0.35,
} = {}) {
  const retainedItems = Array.isArray(items) ? items : []
  const primaryContentItems = retainedItems.filter((item) => hasPrimaryWikiContent(item))
  const sourceCounts = countBySource(primaryContentItems)
  const uniqueSourceCount = sourceCounts.size
  const duplicateCount = countDuplicateUrls(primaryContentItems)
  const duplicateRatio =
    primaryContentItems.length === 0 ? 0 : duplicateCount / primaryContentItems.length
  const problems = []
  const missingAspects = []

  if (primaryContentItems.length < minPrimaryContentCount) {
    problems.push(`有效正文不足，当前仅 ${primaryContentItems.length} 条`)
    missingAspects.push('有效正文不足')
  }

  if (primaryContentItems.length > 0 && uniqueSourceCount < minUniqueSourceCount) {
    problems.push(`来源过于单一，当前仅 ${uniqueSourceCount} 个来源`)
    missingAspects.push('来源多样性不足')
  }

  if (duplicateRatio > maxDuplicateRatio) {
    problems.push(`重复结果比例过高，当前为 ${duplicateRatio.toFixed(2)}`)
    missingAspects.push('结果去重不足')
  }

  const contentScore = Math.min(1, primaryContentItems.length / minPrimaryContentCount)
  const sourceScore =
    minUniqueSourceCount <= 0 ? 1 : Math.min(1, uniqueSourceCount / minUniqueSourceCount)
  const dedupeScore = Math.max(0, 1 - duplicateRatio)
  const coverageScore = Number(((contentScore + sourceScore + dedupeScore) / 3).toFixed(3))

  return {
    passed: problems.length === 0,
    coverageScore,
    problems,
    missingAspects,
    stats: {
      retainedCount: retainedItems.length,
      primaryContentCount: primaryContentItems.length,
      uniqueSourceCount,
      duplicateCount,
      duplicateRatio,
    },
  }
}
