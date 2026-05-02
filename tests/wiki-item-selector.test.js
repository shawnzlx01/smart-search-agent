import { expect, test } from 'bun:test'
import { selectWikiItems } from '../src/lib/wiki-item-selector.js'

function createItem({
  itemId,
  source,
  sourceKey,
  title,
  url,
  publishedAt,
  detailStatus = 'succeeded',
  articleContent = null,
  transcript = null,
  snippet = null,
  rank = null,
}) {
  return {
    itemId,
    source,
    sourceKey,
    title,
    url,
    publishedAt,
    detailStatus,
    articleContent,
    transcript,
    snippet,
    metadata: {
      rank,
    },
  }
}

test('selectWikiItems prioritizes source coverage before filling remaining slots', () => {
  const selection = selectWikiItems({
    items: [
      createItem({
        itemId: 'item_36kr_1',
        source: '36kr',
        sourceKey: '36kr.search',
        title: '36kr rank 1',
        url: 'https://36kr.com/p/1',
        publishedAt: '2026-04-24T08:00:00.000Z',
        articleContent: 'A'.repeat(200),
        rank: 1,
      }),
      createItem({
        itemId: 'item_36kr_2',
        source: '36kr',
        sourceKey: '36kr.search',
        title: '36kr rank 2',
        url: 'https://36kr.com/p/2',
        publishedAt: '2026-04-24T07:00:00.000Z',
        articleContent: 'B'.repeat(300),
        rank: 2,
      }),
      createItem({
        itemId: 'item_weibo_1',
        source: 'weibo',
        sourceKey: 'weibo.search',
        title: 'weibo rank 1',
        url: 'https://weibo.com/1',
        publishedAt: '2026-04-24T09:00:00.000Z',
        articleContent: 'C'.repeat(120),
        rank: 1,
      }),
      createItem({
        itemId: 'item_youtube_1',
        source: 'youtube',
        sourceKey: 'youtube.search',
        title: 'youtube rank 1',
        url: 'https://youtube.com/watch?v=1',
        publishedAt: '2026-04-24T06:00:00.000Z',
        transcript: 'D'.repeat(500),
        rank: 1,
      }),
    ],
    plan: {
      sourcePlans: [
        { sourceKey: '36kr.search' },
        { sourceKey: 'weibo.search' },
        { sourceKey: 'youtube.search' },
      ],
    },
    maxItems: 3,
    maxItemsPerSource: 2,
  })

  expect(selection).toEqual({
    totalItemCount: 4,
    selectedItemCount: 3,
    skippedItemCount: 1,
    contentEligibleItemCount: 4,
    selectedSources: ['36kr', 'weibo', 'youtube'],
    items: [
      expect.objectContaining({ itemId: 'item_36kr_1' }),
      expect.objectContaining({ itemId: 'item_weibo_1' }),
      expect.objectContaining({ itemId: 'item_youtube_1' }),
    ],
  })
})

test('selectWikiItems filters duplicate and contentless entries before ranking', () => {
  const selection = selectWikiItems({
    items: [
      createItem({
        itemId: 'item_1',
        source: '36kr',
        sourceKey: '36kr.search',
        title: 'duplicate newer',
        url: 'https://36kr.com/p/duplicate',
        publishedAt: '2026-04-24T08:00:00.000Z',
        articleContent: 'body',
        rank: 1,
      }),
      createItem({
        itemId: 'item_2',
        source: '36kr',
        sourceKey: '36kr.search',
        title: 'duplicate older',
        url: 'https://36kr.com/p/duplicate',
        publishedAt: '2026-04-24T07:00:00.000Z',
        articleContent: 'older body',
        rank: 2,
      }),
      createItem({
        itemId: 'item_3',
        source: 'weibo',
        sourceKey: 'weibo.search',
        title: 'contentless',
        url: 'https://weibo.com/2',
        publishedAt: '2026-04-24T06:00:00.000Z',
        detailStatus: 'missing',
      }),
    ],
    plan: {
      sourcePlans: [{ sourceKey: '36kr.search' }, { sourceKey: 'weibo.search' }],
    },
    maxItems: 2,
    maxItemsPerSource: 2,
  })

  expect(selection.selectedItemCount).toBe(1)
  expect(selection.contentEligibleItemCount).toBe(1)
  expect(selection.items).toEqual([expect.objectContaining({ itemId: 'item_1' })])
})

test('selectWikiItems does not treat snippet-only entries as content eligible', () => {
  const selection = selectWikiItems({
    items: [
      createItem({
        itemId: 'item_1',
        source: 'weibo',
        sourceKey: 'weibo.search',
        title: '只有摘要',
        url: 'https://weibo.com/1',
        publishedAt: '2026-04-24T08:00:00.000Z',
        detailStatus: 'succeeded',
        snippet: '这是一段摘要，不算正文',
      }),
      createItem({
        itemId: 'item_2',
        source: '36kr',
        sourceKey: '36kr.search',
        title: '有正文',
        url: 'https://36kr.com/p/1',
        publishedAt: '2026-04-24T07:00:00.000Z',
        articleContent: '这是一段正文',
      }),
    ],
    plan: {
      sourcePlans: [{ sourceKey: 'weibo.search' }, { sourceKey: '36kr.search' }],
    },
    maxItems: 2,
    maxItemsPerSource: 2,
  })

  expect(selection.selectedItemCount).toBe(1)
  expect(selection.contentEligibleItemCount).toBe(1)
  expect(selection.items).toEqual([expect.objectContaining({ itemId: 'item_2' })])
})
