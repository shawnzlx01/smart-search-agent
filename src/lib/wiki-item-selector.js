import { DEFAULT_WIKI_COMPILE_MAX_ITEMS, DEFAULT_WIKI_MAX_ITEMS_PER_SOURCE } from './wiki-defaults.js'
import { hasPrimaryWikiContent, pickWikiContent } from './wiki-content.js'

function normalizePositiveInteger(value, fallback) {
  return Number.isInteger(value) && value > 0 ? value : fallback
}

function buildItemDedupeKey(item) {
  return item?.url?.trim() || `${item?.sourceKey ?? 'unknown'}:${item?.title ?? 'untitled'}`
}

function getItemRank(item) {
  const metadataRank = item?.metadata?.rank
  const rank = Number.isFinite(metadataRank) ? metadataRank : item?.rank
  return Number.isFinite(rank) ? rank : null
}

function getPublishedAtMs(item) {
  const publishedAtMs = Date.parse(item?.publishedAt ?? '')
  return Number.isNaN(publishedAtMs) ? null : publishedAtMs
}

function compareNullableNumbers(left, right, nullFallback) {
  if (left === null && right === null) {
    return 0
  }

  if (left === null) {
    return nullFallback
  }

  if (right === null) {
    return -nullFallback
  }

  return left - right
}

function compareItems(left, right, sourceOrder) {
  const leftSourceOrder = sourceOrder.get(left.sourceKey) ?? Number.MAX_SAFE_INTEGER
  const rightSourceOrder = sourceOrder.get(right.sourceKey) ?? Number.MAX_SAFE_INTEGER
  const sourceOrderDiff = leftSourceOrder - rightSourceOrder

  if (sourceOrderDiff !== 0) {
    return sourceOrderDiff
  }

  const rankDiff = compareNullableNumbers(getItemRank(left), getItemRank(right), 1)

  if (rankDiff !== 0) {
    return rankDiff
  }

  const publishedAtDiff = compareNullableNumbers(getPublishedAtMs(right), getPublishedAtMs(left), 1)

  if (publishedAtDiff !== 0) {
    return publishedAtDiff
  }

  const contentLengthDiff = pickWikiContent(right).length - pickWikiContent(left).length

  if (contentLengthDiff !== 0) {
    return contentLengthDiff
  }

  return String(left.title ?? '').localeCompare(String(right.title ?? ''))
}

function canSelectItem(item, selectedCounts, maxItemsPerSource) {
  return (selectedCounts.get(item.source) ?? 0) < maxItemsPerSource
}

function markSelectedItem(item, selectedCounts) {
  selectedCounts.set(item.source, (selectedCounts.get(item.source) ?? 0) + 1)
}

export function selectWikiItems({
  items,
  plan,
  maxItems = DEFAULT_WIKI_COMPILE_MAX_ITEMS,
  maxItemsPerSource = DEFAULT_WIKI_MAX_ITEMS_PER_SOURCE,
} = {}) {
  const sourceOrder = new Map()
  const normalizedMaxItems = normalizePositiveInteger(maxItems, DEFAULT_WIKI_COMPILE_MAX_ITEMS)
  const normalizedMaxItemsPerSource = normalizePositiveInteger(
    maxItemsPerSource,
    DEFAULT_WIKI_MAX_ITEMS_PER_SOURCE
  )
  const planSourceKeys = Array.isArray(plan?.sourcePlans)
    ? [...new Set(plan.sourcePlans.map((sourcePlan) => sourcePlan?.sourceKey).filter(Boolean))]
    : []

  for (const [index, sourceKey] of planSourceKeys.entries()) {
    sourceOrder.set(sourceKey, index)
  }

  const eligibleItems = (Array.isArray(items) ? items : [])
    .filter((item) => item?.detailStatus === 'succeeded' && hasPrimaryWikiContent(item))
    .sort((left, right) => compareItems(left, right, sourceOrder))

  const dedupedItems = []
  const seenKeys = new Set()

  for (const item of eligibleItems) {
    const dedupeKey = buildItemDedupeKey(item)

    if (seenKeys.has(dedupeKey)) {
      continue
    }

    seenKeys.add(dedupeKey)
    dedupedItems.push(item)
  }

  const selectedItems = []
  const selectedCounts = new Map()
  const selectedKeys = new Set()

  for (const sourceKey of planSourceKeys) {
    if (selectedItems.length >= normalizedMaxItems) {
      break
    }

    const nextItem = dedupedItems.find(
      (item) =>
        item.sourceKey === sourceKey &&
        !selectedKeys.has(buildItemDedupeKey(item)) &&
        canSelectItem(item, selectedCounts, normalizedMaxItemsPerSource)
    )

    if (!nextItem) {
      continue
    }

    selectedItems.push(nextItem)
    selectedKeys.add(buildItemDedupeKey(nextItem))
    markSelectedItem(nextItem, selectedCounts)
  }

  for (const item of dedupedItems) {
    if (selectedItems.length >= normalizedMaxItems) {
      break
    }

    const itemKey = buildItemDedupeKey(item)

    if (selectedKeys.has(itemKey) || !canSelectItem(item, selectedCounts, normalizedMaxItemsPerSource)) {
      continue
    }

    selectedItems.push(item)
    selectedKeys.add(itemKey)
    markSelectedItem(item, selectedCounts)
  }

  return {
    totalItemCount: Array.isArray(items) ? items.length : 0,
    contentEligibleItemCount: dedupedItems.length,
    selectedItemCount: selectedItems.length,
    skippedItemCount: Math.max((Array.isArray(items) ? items.length : 0) - selectedItems.length, 0),
    selectedSources: [...new Set(selectedItems.map((item) => item.source))],
    items: selectedItems,
  }
}
