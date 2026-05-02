# Partial Wiki And Relaxed Quality Gate Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** If a crawl produces accepted, persisted items, the task must compile a wiki even when final result validation still reports coverage gaps, and the item quality gate should allow more substantive social/discussion data to land.

**Architecture:** Keep the existing planner/evaluator/discovery/detail/result-validator/wiki pipeline. Change only the post-crawl branch: if result validation asks for retry after retry budget is exhausted and `state.items` is non-empty, record a validation error and route to `compileWiki` instead of `failTask`. Relax quality scoring only for discussion-like short-form sources that contain primary content and match the core topic.

**Tech Stack:** Bun test runner, Hono service, LangGraph workflow in `src/agents/workflow.js`, item quality scoring in `src/lib/item-quality-gate.js`.

---

## Requirement Statement

The current behavior is too strict in two places:

1. A task can crawl and persist useful platform markdown files, but if final validation returns `retry` and the retry budget is exhausted, the workflow routes to `failTask` before `compileWiki`. This leaves users with raw artifacts but no wiki.
2. `evaluateItemQuality()` scores relevance by matching against all plan/query/source keywords. For large plans and short-form sources such as Twitter/X, a useful post may only match the core topic (`AI Agent`) and still be rejected as `LOW_RELEVANCE`.

Required new behavior:

- If accepted items exist after detail processing, the workflow must produce wiki artifacts before ending.
- If final validation still finds missing coverage, the task should finish as `completed_with_errors`, not `failed`, and the validation failure should remain visible in `errors`.
- If there are no accepted items, the task should still fail and should not call `compileWiki`.
- Discussion-like items with primary content and a core topic match should pass relevance even when they do not match long planner facet phrases.
- Duplicate URLs, missing primary content, and obviously unrelated items must still be rejected.
- Historical failed tasks are not automatically backfilled by this change; rerun the task or add a separate backfill command if old task directories need wiki artifacts.

## File Map

- Modify: `tests/search-workflow.test.js`
  - Add a regression test for compiling partial wiki when result validation retry budget is exhausted but accepted items exist.
- Modify: `src/agents/workflow.js`
  - Route exhausted result-validation retries with accepted items to `compileWiki`.
  - Preserve `RESULT_VALIDATION_FAILED` in task errors so final status becomes `completed_with_errors`.
- Modify: `tests/item-quality-gate.test.js`
  - Add a regression test showing a substantive Twitter/X discussion post is accepted with only core topic match.
- Modify: `src/lib/item-quality-gate.js`
  - Add discussion-source/topic-only relaxation while preserving missing-content, duplicate, and unrelated-content rejection.

---

### Task 1: Add Failing Workflow Test For Partial Wiki

**Files:**
- Modify: `tests/search-workflow.test.js`

- [ ] **Step 1: Insert the failing test after `workflow retries planning after result validation rejects crawled items`**

```js
test('workflow compiles partial wiki when result validation retry budget is exhausted with accepted items', async () => {
  await withTempDir(async (dataDir) => {
    const wikiCompilerCalls = []
    const taskStore = createTaskStore({
      dataDir,
      publicBaseUrl: 'https://smart-search.local',
      generateTaskId: () => 'task_partial_wiki_after_validation_retry_exhausted',
    })
    const taskRecord = await taskStore.createTask({
      query: '最近 AI Agent 方向有哪些热门产品、文章和讨论？',
      requestId: 'req_partial_wiki_after_validation_retry_exhausted',
    })

    await taskStore.updateTask(taskRecord.taskId, (record) => ({
      ...record,
      retryCount: 2,
      maxRetryCount: 2,
    }))

    const workflowRunner = createWorkflowRunner({
      taskStore,
      sourceCatalog: createSourceCatalog(),
      planner: {
        async plan() {
          return {
            focusTopic: 'AI Agent',
            keywords: ['AI Agent 热门文章'],
            sourcePlans: [
              {
                sourceKey: '36kr.search',
                keywords: ['AI Agent 热门文章'],
                discoveryLimit: 1,
              },
            ],
          }
        },
      },
      evaluator: {
        async evaluate() {
          return {
            decision: 'accept',
            isMatch: true,
            score: 0.95,
            problems: [],
            keywordAdvice: [],
            sourceAdvice: [],
            retryTargets: [],
            retryReason: '',
          }
        },
      },
      resultValidator: {
        async validate() {
          return {
            isSatisfied: false,
            satisfactionScore: 0.31,
            coverageScore: 0.31,
            missingAspects: ['产品证据不足'],
            sourceGaps: ['产品证据不足'],
            retryKeywords: ['AI Agent 热门产品'],
            retrySourceAdvice: [],
            retryReason: '产品证据不足',
            decision: 'retry',
            validatorStage: 'test',
          }
        },
      },
      commandExecutor: {
        async execute(command) {
          if (command.phase === 'discovery') {
            return {
              stdout: JSON.stringify([
                {
                  rank: 1,
                  title: 'AI Agent 热门文章',
                  date: '2026-04-23',
                  url: 'https://36kr.com/p/partial-wiki',
                },
              ]),
              stderr: '',
              exitCode: 0,
            }
          }

          return {
            stdout: JSON.stringify([
              { field: 'title', value: 'AI Agent 热门文章' },
              { field: 'url', value: 'https://36kr.com/p/partial-wiki' },
              { field: 'body', value: 'AI Agent 热门文章 行业资讯 正文内容 '.repeat(5) },
            ]),
            stderr: '',
            exitCode: 0,
          }
        },
      },
      wikiCompiler: {
        async compile({ items }) {
          wikiCompilerCalls.push(items.map((item) => item.title))

          return {
            pages: [
              {
                title: 'Index',
                pageType: 'index',
                summary: 'Partial wiki index',
                relativePath: 'index.md',
                content: '# Index\n',
              },
            ],
          }
        },
      },
    })

    await workflowRunner.runTask(taskRecord.taskId)

    const nextTaskRecord = await taskStore.getTask(taskRecord.taskId)
    const manifestPath = join(dataDir, 'tasks', taskRecord.taskId, 'wiki', 'manifest.json')

    expect(wikiCompilerCalls).toEqual([['AI Agent 热门文章']])
    expect(await exists(manifestPath)).toBe(true)
    expect(nextTaskRecord.status).toBe('completed_with_errors')
    expect(nextTaskRecord.progress.phase).toBe('completed_with_errors')
    expect(nextTaskRecord.resultValidationAttempts).toEqual([
      expect.objectContaining({
        decision: 'retry',
        retryReason: '产品证据不足',
      }),
    ])
    expect(nextTaskRecord.errors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: 'RESULT_VALIDATION_FAILED',
          message: '产品证据不足',
        }),
      ])
    )
    expect(nextTaskRecord.nodeHistory.map((entry) => entry.node)).toContain('compileWiki')
    expect(nextTaskRecord.nodeHistory.map((entry) => entry.node)).not.toContain('failTask')
  })
})
```

- [ ] **Step 2: Run the focused test and verify RED**

Run:

```bash
bun test tests/search-workflow.test.js --test-name-pattern "partial wiki"
```

Expected:

```text
FAIL
Expected: [["AI Agent 热门文章"]]
Received: []
```

The exact assertion may fail later in the test if `wikiCompilerCalls` changes first, but the failure must show that `compileWiki` was not reached.

### Task 2: Route Exhausted Validation Retries With Items To Wiki

**Files:**
- Modify: `src/agents/workflow.js`

- [ ] **Step 1: Add small helpers near the existing result-validation helpers**

```js
function hasAcceptedWorkflowItems(state) {
  return Array.isArray(state?.items) && state.items.length > 0
}

function buildResultValidationError(validation) {
  return createErrorEntry({
    code: 'RESULT_VALIDATION_FAILED',
    message:
      validation?.retryReason ||
      formatTextList(validation?.missingAspects) ||
      'Result validation requested retry after retry budget was exhausted',
  })
}
```

- [ ] **Step 2: Update `resultValidatorNode` after `validation` is available**

Replace the `shouldRetry`, `nextRetryCount`, and `nextAction` block with:

```js
const shouldRetry = validation.decision === 'retry'
const nextRetryCount = shouldRetry ? state.retryCount + 1 : state.retryCount
const retryBudgetExhausted = shouldRetry && nextRetryCount > state.maxRetryCount
const shouldCompilePartialWiki = retryBudgetExhausted && hasAcceptedWorkflowItems(state)
const nextAction =
  validation.decision === 'accept'
    ? 'compileWiki'
    : shouldRetry && nextRetryCount <= state.maxRetryCount
      ? 'planner'
      : shouldCompilePartialWiki
        ? 'compileWiki'
        : 'failTask'
const nextErrors = shouldCompilePartialWiki
  ? [...state.errors, buildResultValidationError(validation)]
  : state.errors
```

Then update the `markNodeFinished()` mutation:

```js
mutate(taskRecord) {
  taskRecord.retryCount = nextRetryCount
  taskRecord.resultValidationAttempts = nextValidationAttempts
  taskRecord.errors = nextErrors
},
```

And update the returned state object:

```js
return {
  resultValidationAttempts: nextValidationAttempts,
  retryCount: nextRetryCount,
  errors: nextErrors,
  feedback: nextFeedback,
}
```

- [ ] **Step 3: Update `routeAfterResultValidation`**

Replace the final retry branch with:

```js
if (latestValidation?.decision === 'retry') {
  if (state.retryCount <= state.maxRetryCount) {
    return 'planner'
  }

  if (hasAcceptedWorkflowItems(state)) {
    return 'compileWiki'
  }
}

return 'failTask'
```

- [ ] **Step 4: Run the workflow test and verify GREEN**

Run:

```bash
bun test tests/search-workflow.test.js --test-name-pattern "partial wiki"
```

Expected:

```text
1 pass
```

### Task 3: Add Failing Quality Gate Test For Discussion Posts

**Files:**
- Modify: `tests/item-quality-gate.test.js`

- [ ] **Step 1: Insert this test before `item quality gate rejects near-miss non-AI agent content`**

```js
test('item quality gate accepts substantive discussion posts with core topic match', () => {
  const discussionPlan = {
    focusTopic: 'AI Agent',
    keywords: [
      'AI Agent 最新热门讨论',
      'AI Agent 社区讨论 最近',
      'AI Agent trending discussions',
      'AI Agent community threads recent',
      'AI Agent build in public showcase',
    ],
    sourcePlans: [
      {
        aspectId: 'discussions',
        sourceKey: 'twitter.search',
        keywords: [
          'AI Agent 最新热门讨论',
          'AI Agent 社区讨论 最近',
          'AI Agent trending discussions',
          'AI Agent community threads recent',
          'AI Agent build in public showcase',
        ],
        discoveryLimit: 10,
      },
    ],
  }

  const result = evaluateItemQuality({
    query: '最近 AI Agent 方向有哪些热门产品、文章和讨论？',
    plan: discussionPlan,
    item: {
      itemId: 'item_twitter_discussion',
      source: 'twitter',
      sourceKey: 'twitter.search',
      contentType: 'post',
      title: 'OpenAI 今天发了 workspace agents',
      url: 'https://x.com/i/status/2047238190977691964',
      detailStatus: 'succeeded',
      articleContent:
        'OpenAI 今天发了 workspace agents。它能在云端持续跑任务，能接工具和数据，能在 ChatGPT 和 Slack 里协作，还带权限、审批、分析和共享机制。',
    },
    seenUrls: new Set(),
  })

  expect(result).toEqual(
    expect.objectContaining({
      decision: 'accept',
      accepted: true,
      reasons: [],
      matchedKeywords: expect.arrayContaining(['AI Agent']),
    })
  )
  expect(result.score).toBeGreaterThanOrEqual(0.25)
})
```

- [ ] **Step 2: Run the focused test and verify RED**

Run:

```bash
bun test tests/item-quality-gate.test.js --test-name-pattern "substantive discussion"
```

Expected:

```text
FAIL
Expected decision: "accept"
Received decision: "reject"
```

### Task 4: Relax Quality Gate For Substantive Discussion Items

**Files:**
- Modify: `src/lib/item-quality-gate.js`

- [ ] **Step 1: Add discussion source constants below `SEARCH_TERM_SYNONYMS`**

```js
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
```

- [ ] **Step 2: Add helper functions after `collectFacetKeywords`**

```js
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
```

- [ ] **Step 3: Replace the relevance score block in `evaluateItemQuality`**

Replace:

```js
const relevanceScore = hasCoreTopicMatch && hasFacetMatch
  ? Math.max(keywordRelevanceScore, minRelevanceScore)
  : keywordRelevanceScore
```

With:

```js
const hasSubstantivePrimaryContent = hasPrimaryWikiContent(item) && content.trim().length >= minContentChars
const allowCoreTopicOnly =
  hasCoreTopicMatch && hasSubstantivePrimaryContent && isDiscussionLikeItem(item, plan)
const relevanceScore = hasCoreTopicMatch && (hasFacetMatch || allowCoreTopicOnly)
  ? Math.max(keywordRelevanceScore, minRelevanceScore)
  : keywordRelevanceScore
```

- [ ] **Step 4: Run quality gate tests and verify GREEN**

Run:

```bash
bun test tests/item-quality-gate.test.js
```

Expected:

```text
pass
```

The existing tests must still prove that missing primary content, duplicate URLs, near-miss non-AI `agent` content, and irrelevant content are rejected.

### Task 5: Full Regression And Manual Verification

**Files:**
- No production files beyond Tasks 2 and 4.

- [ ] **Step 1: Run focused regression tests**

Run:

```bash
bun test tests/item-quality-gate.test.js tests/search-workflow.test.js
```

Expected:

```text
pass
```

- [ ] **Step 2: Run the full test suite**

Run:

```bash
bun test
```

Expected:

```text
pass
```

- [ ] **Step 3: Start the dev server**

Run:

```bash
bun run dev
```

Expected:

```text
server listening
```

If port `3000` is busy, use the existing environment config pattern in `.env` to select a free port.

- [ ] **Step 4: Submit a query that includes products, articles, and discussions**

Run:

```bash
curl -s -X POST http://127.0.0.1:3000/api/search \
  -H 'content-type: application/json' \
  -d '{"query":"最近 AI Agent 方向有哪些热门产品、文章和讨论？"}'
```

Expected:

```json
{
  "taskId": "task_...",
  "status": "queued"
}
```

- [ ] **Step 5: Poll the task detail until terminal**

Run, replacing the task id:

```bash
curl -s http://127.0.0.1:3000/api/search/task_REPLACE/detail | jq '{status, progress, itemCount, rejectedItemCount, wiki}'
```

Expected when accepted items exist:

```json
{
  "status": "completed_with_errors",
  "wiki": {
    "indexUrl": "http://127.0.0.1:3000/data/tasks/task_REPLACE/wiki/index.md",
    "pageCount": 1
  }
}
```

`status` may be `completed` if final validation accepts the result. The critical acceptance criterion is that any terminal task with accepted items has a non-null `wiki.indexUrl`.

- [ ] **Step 6: Confirm raw and wiki artifacts**

Run:

```bash
find data/tasks/task_REPLACE -maxdepth 3 -type f | sort
```

Expected:

```text
data/tasks/task_REPLACE/wiki/manifest.json
data/tasks/task_REPLACE/wiki/index.md
```

Platform markdown files should still exist under platform directories for accepted items.

## Self-Review

- Spec coverage: The plan covers partial wiki compilation, validation-error preservation, relaxed discussion scoring, and no-wiki behavior for zero accepted items by preserving the existing `runDetail` failure path.
- Placeholder scan: No `TBD`, `TODO`, or unspecified implementation steps remain.
- Type consistency: The plan uses existing names: `resultValidationAttempts`, `retryCount`, `maxRetryCount`, `errors`, `compileWiki`, `RESULT_VALIDATION_FAILED`, `evaluateItemQuality()`, `sourceKey`, `contentType`, and `articleContent`.
