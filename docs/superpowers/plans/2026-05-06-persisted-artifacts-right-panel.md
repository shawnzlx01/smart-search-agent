# Persisted Artifacts Right Panel Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Show the right-side article panel only after article markdown has been persisted and exposed through task detail snapshots.

**Architecture:** Keep backend task events unchanged. Add a persisted-only article selector in `public/assets/artifacts.js`, then make `public/assets/app.js` render the right panel only from task detail snapshots and ignore live crawl events for that panel.

**Tech Stack:** Bun, browser ES modules, Hono backend detail API, `bun test`.

---

### Task 1: Gate Right Panel On Persisted Artifacts

**Files:**
- Modify: `tests/frontend-artifacts.test.js`
- Modify: `public/assets/artifacts.js`
- Modify: `public/assets/app.js`

- [ ] **Step 1: Write failing persisted-only tests**

Add `collectPersistedTaskArticles` to the import list in `tests/frontend-artifacts.test.js`:

```js
import {
  applyCrawlDataEvent,
  collectArticleGroups,
  collectArtifactGroups,
  collectPersistedTaskArticles,
  groupArticleEntries,
  mergeArticleEntries,
  normalizeArtifactFetchUrl,
  parseArtifactMarkdown,
} from '../public/assets/artifacts.js'
```

Add these tests near the existing artifact collection tests:

```js
test('collectPersistedTaskArticles returns only articles with artifact urls', () => {
  const articles = collectPersistedTaskArticles({
    items: [
      {
        itemId: 'item_ready',
        source: 'github',
        sourceKey: 'github.repo',
        title: 'Persisted Article',
        url: 'https://example.com/persisted',
        artifactName: 'Persisted Article.md',
        artifactUrl: '/data/tasks/task_demo/github/Persisted%20Article.md',
      },
      {
        itemId: 'item_live_only',
        source: 'reddit',
        sourceKey: 'reddit.thread',
        title: 'Live Only Article',
        url: 'https://example.com/live',
        artifactName: null,
        artifactUrl: null,
      },
    ],
    platforms: [],
  })

  expect(articles).toEqual([
    expect.objectContaining({
      itemId: 'item_ready',
      title: 'Persisted Article',
      artifactUrl: '/data/tasks/task_demo/github/Persisted%20Article.md',
    }),
  ])
})

test('collectPersistedTaskArticles stays empty before data is written to disk', () => {
  const liveArticles = applyCrawlDataEvent([], {
    type: 'item.accepted',
    payload: {
      itemId: 'item_live_only',
      source: 'github',
      sourceKey: 'github.repo',
      title: 'Live Accepted Article',
      url: 'https://example.com/live',
    },
  })

  expect(liveArticles).toHaveLength(1)
  expect(liveArticles[0].artifactUrl).toBeNull()
  expect(
    collectPersistedTaskArticles({
      items: [
        {
          itemId: 'item_live_only',
          source: 'github',
          sourceKey: 'github.repo',
          title: 'Live Accepted Article',
          url: 'https://example.com/live',
          artifactName: null,
          artifactUrl: null,
        },
      ],
      platforms: [],
    })
  ).toEqual([])
})
```

- [ ] **Step 2: Run the focused test to verify it fails**

Run: `bun test tests/frontend-artifacts.test.js`

Expected: FAIL because `collectPersistedTaskArticles` is not exported by `public/assets/artifacts.js`.

- [ ] **Step 3: Implement the persisted-only selector**

In `public/assets/artifacts.js`, add this export after `collectTaskArticles`:

```js
export function collectPersistedTaskArticles(task) {
  return collectTaskArticles(task).filter((article) => Boolean(article.artifactUrl))
}
```

- [ ] **Step 4: Gate app rendering on the persisted-only selector**

In `public/assets/app.js`, import `collectPersistedTaskArticles` from `./artifacts.js` and update `updateArtifactPanelFromTask()`:

```js
  state.articleEntries = mergeArticleEntries(state.articleEntries, collectPersistedTaskArticles(task))
```

Update `updateArtifactPanelFromEvent()` so live crawl events do not mutate the right panel:

```js
function updateArtifactPanelFromEvent() {
}
```

- [ ] **Step 5: Run focused tests to verify they pass**

Run: `bun test tests/frontend-artifacts.test.js`

Expected: PASS.

- [ ] **Step 6: Run full verification**

Run: `bun test`

Expected: PASS for the full test suite.
