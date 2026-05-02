# Incremental Result Validation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Change the search workflow so detail results are quality-gated as they arrive, useful items are persisted incrementally, and final result validation uses a structured evidence package to decide whether another search round is needed.

**Architecture:** Add a cheap per-item quality gate for detail results, keep `resultValidator` as a round-level aggregate evaluator, and feed it a deterministic evidence package instead of a naive first-N item slice. `runDetail` will normalize and persist accepted/rejected item decisions incrementally, optionally request early stop when enough evidence exists, then run final validation over accepted items at the end of the round.

**Tech Stack:** Bun, Hono, LangGraph, LangChain/OpenAI, Zod, Bun test

---

## File Map

- Create: `src/lib/item-quality-gate.js`
  - Deterministic per-item gate. Returns `accepted`, `rejected`, score, and reasons. No LLM dependency.
- Create: `src/lib/result-evidence-package.js`
  - Builds the aggregate evidence package for final `resultValidator`: stats, source distribution, coverage matrix, representative samples, and known gaps.
- Modify: `src/agents/result-validator.js`
  - Accept an optional `evidencePackage`. Prefer evidence-package prompt over raw first-N `items` prompt.
- Modify: `src/agents/workflow.js`
  - Change `runDetailNode` to process completed detail commands incrementally, persist accepted items as soon as they pass the gate, record rejected decisions, and pass accepted items plus evidence package to `resultValidator`.
- Modify: `src/lib/task-store.js`
  - Add rejected-item decision persistence and expose accepted/rejected counts in task detail.
- Test: `tests/item-quality-gate.test.js`
  - Unit tests for per-item acceptance/rejection.
- Test: `tests/result-evidence-package.test.js`
  - Unit tests for representative evidence package generation.
- Test: `tests/result-validator.test.js`
  - Verify the validator prompt uses the evidence package and does not rely on first-N raw item slicing when evidence is provided.
- Test: `tests/search-workflow.test.js`
  - Integration tests for incremental accepted/rejected persistence, final aggregate validation, and retry feedback.
- Test: `tests/task-store.test.js`
  - Persistence tests for rejected decisions and task detail counters.

Repo note: this checkout may not contain `.git` metadata. Plan steps omit commit commands; if executed in a real git clone, commit after each task with a short imperative subject.

---

## Task 1: Add Deterministic Per-Item Quality Gate

**Files:**
- Create: `src/lib/item-quality-gate.js`
- Create/Modify: `tests/item-quality-gate.test.js`

- [ ] **Step 1: Write the failing tests**

```js
import { expect, test } from 'bun:test'
import { evaluateItemQuality } from '../src/lib/item-quality-gate.js'

const plan = {
  focusTopic: 'AI Agent',
  keywords: ['AI Agent 行业资讯', 'AI Agent 产品发布'],
  sourcePlans: [
    {
      sourceKey: '36kr.search',
      keywords: ['AI Agent 行业资讯', 'AI Agent 产品发布'],
      discoveryLimit: 5,
    },
  ],
}

test('item quality gate accepts useful detail content and reports matched keywords', () => {
  const result = evaluateItemQuality({
    query: 'AI Agent 行业资讯和产品发布',
    plan,
    item: {
      itemId: 'item_accept',
      source: '36kr',
      sourceKey: '36kr.search',
      title: 'AI Agent 产品发布进入密集期',
      url: 'https://36kr.com/p/1',
      detailStatus: 'succeeded',
      articleContent: '这是一篇关于 AI Agent 行业资讯和产品发布的正文，包含落地案例和融资进展。',
    },
    seenUrls: new Set(),
  })

  expect(result).toEqual(
    expect.objectContaining({
      decision: 'accept',
      accepted: true,
      score: expect.any(Number),
      matchedKeywords: expect.arrayContaining(['AI Agent 行业资讯', 'AI Agent 产品发布']),
      reasons: [],
    })
  )
})

test('item quality gate rejects missing primary content', () => {
  const result = evaluateItemQuality({
    query: 'AI Agent 行业资讯',
    plan,
    item: {
      itemId: 'item_missing',
      source: 'weibo',
      sourceKey: 'weibo.search',
      title: '只有标题',
      url: 'https://weibo.com/1',
      detailStatus: 'missing',
      articleContent: null,
      transcript: null,
    },
    seenUrls: new Set(),
  })

  expect(result).toEqual(
    expect.objectContaining({
      decision: 'reject',
      accepted: false,
      reasons: expect.arrayContaining(['PRIMARY_CONTENT_MISSING']),
    })
  )
})

test('item quality gate rejects duplicate urls', () => {
  const result = evaluateItemQuality({
    query: 'AI Agent 行业资讯',
    plan,
    item: {
      itemId: 'item_duplicate',
      source: '36kr',
      sourceKey: '36kr.search',
      title: 'AI Agent 行业资讯',
      url: 'https://36kr.com/p/duplicate',
      detailStatus: 'succeeded',
      articleContent: 'AI Agent 行业资讯 正文内容足够长',
    },
    seenUrls: new Set(['https://36kr.com/p/duplicate']),
  })

  expect(result).toEqual(
    expect.objectContaining({
      decision: 'reject',
      accepted: false,
      reasons: expect.arrayContaining(['DUPLICATE_URL']),
    })
  )
})

test('item quality gate rejects low relevance content', () => {
  const result = evaluateItemQuality({
    query: 'AI Agent 行业资讯',
    plan,
    item: {
      itemId: 'item_irrelevant',
      source: '36kr',
      sourceKey: '36kr.search',
      title: '新能源汽车供应链动态',
      url: 'https://36kr.com/p/irrelevant',
      detailStatus: 'succeeded',
      articleContent: '本文讨论新能源汽车供应链、动力电池和充电桩市场。',
    },
    seenUrls: new Set(),
  })

  expect(result).toEqual(
    expect.objectContaining({
      decision: 'reject',
      accepted: false,
      reasons: expect.arrayContaining(['LOW_RELEVANCE']),
    })
  )
})
```

- [ ] **Step 2: Run tests and verify failure**

Run:

```bash
bun test tests/item-quality-gate.test.js
```

Expected: FAIL with an import error for `../src/lib/item-quality-gate.js`.

- [ ] **Step 3: Implement the quality gate**

Create `src/lib/item-quality-gate.js`:

```js
import { hasPrimaryWikiContent, pickPrimaryWikiContent } from './wiki-content.js'

const DEFAULT_MIN_CONTENT_CHARS = 20
const DEFAULT_MIN_RELEVANCE_SCORE = 0.25

function normalizeText(value) {
  return String(value ?? '').trim().toLowerCase()
}

function normalizeUrl(value) {
  return String(value ?? '').trim()
}

function unique(values) {
  return [...new Set(values.filter(Boolean))]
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

function keywordMatches(keyword, haystack) {
  const normalizedKeyword = normalizeText(keyword)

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
  const relevanceScore = keywords.length === 0 ? 1 : matchedKeywords.length / keywords.length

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
```

- [ ] **Step 4: Run tests and verify pass**

Run:

```bash
bun test tests/item-quality-gate.test.js
```

Expected: PASS.

---

## Task 2: Build Aggregate Evidence Package

**Files:**
- Create: `src/lib/result-evidence-package.js`
- Create/Modify: `tests/result-evidence-package.test.js`

- [ ] **Step 1: Write the failing tests**

```js
import { expect, test } from 'bun:test'
import { buildResultEvidencePackage } from '../src/lib/result-evidence-package.js'

const plan = {
  focusTopic: 'AI Agent',
  keywords: ['AI Agent 行业资讯', 'AI Agent 产品发布'],
  sourcePlans: [
    {
      sourceKey: '36kr.search',
      keywords: ['AI Agent 行业资讯'],
      discoveryLimit: 5,
    },
    {
      sourceKey: 'youtube.search',
      keywords: ['AI Agent 产品发布'],
      discoveryLimit: 5,
    },
  ],
}

test('evidence package summarizes accepted items, rejected decisions, and coverage', () => {
  const result = buildResultEvidencePackage({
    query: 'AI Agent 行业资讯和产品发布',
    plan,
    acceptedItems: [
      {
        itemId: 'item_1',
        source: '36kr',
        sourceKey: '36kr.search',
        contentType: 'article',
        title: 'AI Agent 行业资讯进入落地期',
        url: 'https://36kr.com/p/1',
        publishedAt: '2026-04-20',
        articleContent: 'AI Agent 行业资讯 正文 '.repeat(40),
        detailStatus: 'succeeded',
      },
      {
        itemId: 'item_2',
        source: 'youtube',
        sourceKey: 'youtube.search',
        contentType: 'video',
        title: 'AI Agent 产品发布演示',
        url: 'https://youtube.com/watch?v=1',
        transcript: 'AI Agent 产品发布 视频字幕 '.repeat(40),
        detailStatus: 'succeeded',
      },
    ],
    rejectedItems: [
      {
        itemId: 'item_3',
        title: '无正文',
        source: 'weibo',
        sourceKey: 'weibo.search',
        reasons: ['PRIMARY_CONTENT_MISSING'],
      },
    ],
    errors: [
      {
        code: 'DETAIL_COMMAND_FAILED',
        sourceKey: 'zhihu.question',
      },
    ],
  })

  expect(result.roundStats).toEqual(
    expect.objectContaining({
      acceptedItemCount: 2,
      rejectedItemCount: 1,
      crawlErrorCount: 1,
    })
  )
  expect(result.roundStats.sourceCounts).toEqual({
    '36kr.search': 1,
    'youtube.search': 1,
  })
  expect(result.coverageMatrix).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        aspect: 'AI Agent 行业资讯',
        matchedItemCount: 1,
        representativeItemIds: ['item_1'],
      }),
      expect.objectContaining({
        aspect: 'AI Agent 产品发布',
        matchedItemCount: 1,
        representativeItemIds: ['item_2'],
      }),
    ])
  )
  expect(result.representativeItems).toHaveLength(2)
  expect(result.representativeItems[0].contentPreview.length).toBeLessThanOrEqual(800)
})
```

- [ ] **Step 2: Run tests and verify failure**

Run:

```bash
bun test tests/result-evidence-package.test.js
```

Expected: FAIL with an import error for `../src/lib/result-evidence-package.js`.

- [ ] **Step 3: Implement evidence package builder**

Create `src/lib/result-evidence-package.js`:

```js
import { pickPrimaryWikiContent } from './wiki-content.js'

const DEFAULT_MAX_REPRESENTATIVE_ITEMS = 12
const DEFAULT_MAX_CONTENT_PREVIEW_CHARS = 800

function normalizeText(value) {
  return String(value ?? '').trim().toLowerCase()
}

function unique(values) {
  return [...new Set(values.filter(Boolean))]
}

function countBy(items, pickKey) {
  return items.reduce((accumulator, item) => {
    const key = pickKey(item) ?? 'unknown'
    accumulator[key] = (accumulator[key] ?? 0) + 1
    return accumulator
  }, {})
}

function collectAspects({ query, plan }) {
  const sourceKeywords = Array.isArray(plan?.sourcePlans)
    ? plan.sourcePlans.flatMap((sourcePlan) =>
        Array.isArray(sourcePlan?.keywords) ? sourcePlan.keywords : []
      )
    : []

  return unique([
    ...(Array.isArray(plan?.keywords) ? plan.keywords : []),
    ...sourceKeywords,
    plan?.focusTopic,
    query,
  ])
}

function aspectMatchesItem(aspect, item) {
  const haystack = normalizeText(
    [item?.title, item?.snippet, pickPrimaryWikiContent(item)].filter(Boolean).join('\n')
  )
  const normalizedAspect = normalizeText(aspect)

  if (!normalizedAspect) {
    return false
  }

  if (haystack.includes(normalizedAspect)) {
    return true
  }

  const tokens = normalizedAspect
    .split(/[\s,，、:：/|]+/g)
    .map((token) => token.trim())
    .filter((token) => token.length >= 2)

  return tokens.length > 0 && tokens.every((token) => haystack.includes(token))
}

function scoreRepresentativeItem(item, aspectMatches) {
  const contentLength = pickPrimaryWikiContent(item).length
  const detailBonus = item?.detailStatus === 'succeeded' ? 1 : 0
  const matchBonus = aspectMatches.length
  const publishedAtMs = Date.parse(item?.publishedAt ?? '')
  const freshnessBonus = Number.isNaN(publishedAtMs) ? 0 : 1

  return matchBonus * 10 + detailBonus * 3 + freshnessBonus + Math.min(contentLength / 1000, 5)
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
  const aspects = collectAspects({ query, plan })
  const items = Array.isArray(acceptedItems) ? acceptedItems : []
  const rejected = Array.isArray(rejectedItems) ? rejectedItems : []
  const crawlErrors = Array.isArray(errors) ? errors : []
  const coverageMatrix = aspects.map((aspect) => {
    const matchedItems = items.filter((item) => aspectMatchesItem(aspect, item))

    return {
      aspect,
      matchedItemCount: matchedItems.length,
      representativeItemIds: matchedItems.slice(0, 3).map((item) => item.itemId),
    }
  })
  const aspectMatchesByItemId = new Map(
    items.map((item) => [
      item.itemId,
      coverageMatrix
        .filter((entry) => entry.representativeItemIds.includes(item.itemId))
        .map((entry) => entry.aspect),
    ])
  )
  const representativeItems = [...items]
    .map((item) => {
      const matchedAspects = aspects.filter((aspect) => aspectMatchesItem(aspect, item))

      return {
        item,
        matchedAspects,
        score: scoreRepresentativeItem(item, matchedAspects),
      }
    })
    .sort((left, right) => right.score - left.score)
    .slice(0, maxRepresentativeItems)
    .map(({ item, matchedAspects }) => ({
      itemId: item.itemId,
      source: item.source,
      sourceKey: item.sourceKey,
      contentType: item.contentType,
      title: item.title,
      url: item.url,
      publishedAt: item.publishedAt ?? null,
      detailStatus: item.detailStatus ?? null,
      matchedAspects:
        matchedAspects.length > 0 ? matchedAspects : aspectMatchesByItemId.get(item.itemId) ?? [],
      contentPreview: pickPrimaryWikiContent(item).slice(0, maxContentPreviewChars),
    }))
  const knownGaps = coverageMatrix
    .filter((entry) => entry.matchedItemCount === 0)
    .map((entry) => `${entry.aspect} 缺少有效证据`)

  return {
    query,
    plan,
    roundStats: {
      acceptedItemCount: items.length,
      rejectedItemCount: rejected.length,
      crawlErrorCount: crawlErrors.length,
      sourceCounts: countBy(items, (item) => item.sourceKey ?? item.source),
      contentTypeCounts: countBy(items, (item) => item.contentType),
      rejectionReasonCounts: countBy(
        rejected.flatMap((entry) =>
          Array.isArray(entry.reasons) ? entry.reasons.map((reason) => ({ reason })) : []
        ),
        (entry) => entry.reason
      ),
    },
    coverageMatrix,
    representativeItems,
    knownGaps,
  }
}
```

- [ ] **Step 4: Run tests and verify pass**

Run:

```bash
bun test tests/result-evidence-package.test.js
```

Expected: PASS.

---

## Task 3: Teach Result Validator to Use Evidence Packages

**Files:**
- Modify: `src/agents/result-validator.js`
- Modify: `tests/result-validator.test.js`

- [ ] **Step 1: Add failing evidence-package prompt test**

Append to `tests/result-validator.test.js`:

```js
test('result validator uses an evidence package when provided', async () => {
  const calls = []
  const validator = createResultValidatorAgent({
    sourceCatalog: createSourceCatalog(),
    model: createCapturingModelStub(
      {
        isSatisfied: false,
        satisfactionScore: 0.58,
        coverageScore: 0.5,
        missingAspects: ['AI Agent 产品发布'],
        sourceGaps: ['产品发布证据不足'],
        retryKeywords: ['AI Agent 新产品发布'],
        retrySourceAdvice: ['36kr.search'],
        retryReason: '产品发布维度证据不足',
        decision: 'retry',
      },
      calls
    ),
  })

  await validator.validate({
    query: 'AI Agent 行业资讯和产品发布',
    plan: {
      focusTopic: 'AI Agent',
      keywords: ['AI Agent 行业资讯', 'AI Agent 产品发布'],
      sourcePlans: [],
    },
    items: Array.from({ length: 20 }, (_, index) => ({
      itemId: `item_${index + 1}`,
      source: '36kr',
      sourceKey: '36kr.search',
      title: `文章 ${index + 1}`,
      url: `https://36kr.com/p/${index + 1}`,
      detailStatus: 'succeeded',
      articleContent: `正文 ${index + 1} `.repeat(200),
    })),
    evidencePackage: {
      roundStats: {
        acceptedItemCount: 20,
        rejectedItemCount: 4,
        crawlErrorCount: 1,
        sourceCounts: { '36kr.search': 20 },
      },
      coverageMatrix: [
        {
          aspect: 'AI Agent 行业资讯',
          matchedItemCount: 18,
          representativeItemIds: ['item_1', 'item_2'],
        },
        {
          aspect: 'AI Agent 产品发布',
          matchedItemCount: 0,
          representativeItemIds: [],
        },
      ],
      representativeItems: [
        {
          itemId: 'item_1',
          title: 'AI Agent 行业资讯',
          sourceKey: '36kr.search',
          contentPreview: '行业资讯正文',
        },
      ],
      knownGaps: ['AI Agent 产品发布 缺少有效证据'],
    },
  })

  const invokeCall = calls.find((call) => call.type === 'invoke')
  const payload = JSON.parse(invokeCall.messages[1].content)

  expect(payload.evidencePackage.roundStats.acceptedItemCount).toBe(20)
  expect(payload.items).toBeUndefined()
  expect(invokeCall.messages[0].content).toContain('evidence package')
  expect(invokeCall.messages[0].content).toContain('不要进行新的网页搜索')
})
```

- [ ] **Step 2: Run test and verify failure**

Run:

```bash
bun test tests/result-validator.test.js
```

Expected: FAIL because `validate` does not accept or prompt with `evidencePackage`.

- [ ] **Step 3: Modify `result-validator.js`**

Update `validate` signature and prompt construction:

```js
function buildEvidencePackagePrompt({
  query,
  plan,
  sourceCatalog,
  taskId,
  requestId,
  rules,
  evidencePackage,
}) {
  const availableSources = (sourceCatalog?.listDiscoverySources?.() ?? []).map((source) => ({
    sourceKey: source.sourceKey,
    source: source.source,
    description: source.description,
    contentType: source.contentType,
    supportsDetail: source.supportsDetail,
  }))

  return [
    {
      role: 'system',
      content: `你是抓取结果校验 agent。你只基于输入的 evidence package 判断当前轮 accepted items 是否足够满足用户 query，不要进行新的网页搜索，不要调用外部工具，不要补写完整搜索计划。

判断要求:
- evidencePackage.roundStats 是当前轮全局统计。
- evidencePackage.coverageMatrix 是 query/plan 维度覆盖情况。
- evidencePackage.representativeItems 是代码筛选出的代表性证据样本，不代表全部数据。
- 不要因为单条内容不能覆盖所有维度就失败，要判断整体资料集是否足够。
- decision=accept 表示当前 accepted items 足以支撑后续 wiki/report。
- decision=retry 表示有明确缺口，且 retryKeywords 或 retrySourceAdvice 能指导下一轮搜索。
- decision=fail 表示当前来源体系或多轮结果无法满足需求，且没有清晰可执行的补救方向。

输出要求:
- 只输出结构化 JSON，不要 Markdown。
- missingAspects、sourceGaps、retryKeywords、retrySourceAdvice 每项最多 5 条。
- retry 时 retryReason 必须说明缺口和下一轮目标。`,
    },
    {
      role: 'user',
      content: JSON.stringify(
        {
          taskId,
          requestId,
          query,
          plan,
          evidencePackage,
          availableSources,
          deterministicRules: rules,
        },
        null,
        2
      ),
    },
  ]
}
```

Then change `validate`:

```js
async function validate({
  query,
  plan,
  items,
  evidencePackage = null,
  attempt = null,
  taskId = null,
  requestId = null,
}) {
  if (!resolvedModel) {
    throw createResultValidatorError(
      'RESULT_VALIDATOR_MODEL_REQUIRED',
      'Result validator requires an LLM model configuration'
    )
  }

  const rules = evaluateResultValidationRules({ items, ...ruleOptions })

  if (!rules.passed) {
    return {
      isSatisfied: false,
      satisfactionScore: rules.coverageScore,
      coverageScore: rules.coverageScore,
      missingAspects: rules.missingAspects,
      sourceGaps: [],
      retryKeywords: Array.isArray(plan?.keywords) ? plan.keywords : [],
      retrySourceAdvice: [],
      retryReason: rules.problems.join('；'),
      decision: 'retry',
      validatorStage: 'rules',
      attempt,
      stats: rules.stats,
    }
  }

  try {
    const runnable = resolvedModel.withStructuredOutput(resultValidationSchema)
    const messages = evidencePackage
      ? buildEvidencePackagePrompt({
          query,
          plan,
          sourceCatalog,
          taskId,
          requestId,
          rules,
          evidencePackage,
        })
      : buildResultValidatorPrompt({
          query,
          plan,
          items,
          sourceCatalog,
          taskId,
          requestId,
          rules,
          maxItems: maxPromptItems,
          maxContentPreviewChars,
        })
    const response = await withTimeout(() => runnable.invoke(messages), {
      timeoutMs: resolvedTimeoutMs,
      onTimeout: () =>
        createResultValidatorError(
          'RESULT_VALIDATOR_TIMEOUT',
          `Result validator invocation timed out after ${resolvedTimeoutMs}ms`
        ),
    })

    return {
      ...resultValidationSchema.parse(response),
      validatorStage: evidencePackage ? 'evidence_llm' : 'llm',
      attempt,
      stats: rules.stats,
    }
  } catch (error) {
    if (error?.code === 'RESULT_VALIDATOR_TIMEOUT') {
      throw error
    }

    if (error instanceof z.ZodError) {
      throw createResultValidatorError(
        'RESULT_VALIDATOR_RESPONSE_INVALID',
        error.message,
        error
      )
    }

    throw createResultValidatorError(
      'RESULT_VALIDATOR_INVOCATION_FAILED',
      error?.message ?? 'Result validator invocation failed',
      error
    )
  }
}
```

- [ ] **Step 4: Run validator tests**

Run:

```bash
bun test tests/result-validator.test.js
```

Expected: PASS.

---

## Task 4: Persist Rejected Item Decisions

**Files:**
- Modify: `src/lib/task-store.js`
- Modify: `tests/task-store.test.js`

- [ ] **Step 1: Add failing persistence test**

Append to `tests/task-store.test.js`:

```js
test('task store writes rejected item decisions and exposes rejection counts', async () => {
  await withTempDir(async (dataDir) => {
    const taskStore = createTaskStore({
      dataDir,
      publicBaseUrl: 'https://smart-search.local',
      generateTaskId: () => 'task_rejected_items',
    })
    const task = await taskStore.createTask({
      query: 'AI Agent 行业资讯',
      requestId: 'req_rejected_items',
    })

    await taskStore.writeRejectedItems(task.taskId, [
      {
        itemId: 'item_rejected_1',
        source: 'weibo',
        sourceKey: 'weibo.search',
        title: '只有标题',
        url: 'https://weibo.com/1',
        reasons: ['PRIMARY_CONTENT_MISSING'],
        score: 0,
      },
    ])

    const detail = await taskStore.getTaskDetail(task.taskId)

    expect(detail.rejectedItemCount).toBe(1)
    expect(detail.artifacts.rejectedItemsUrl).toBe(
      'https://smart-search.local/data/tasks/task_rejected_items/run/rejected-items.json'
    )
  })
})
```

- [ ] **Step 2: Run test and verify failure**

Run:

```bash
bun test tests/task-store.test.js
```

Expected: FAIL because `writeRejectedItems` and `rejectedItemsUrl` do not exist.

- [ ] **Step 3: Add store support**

In `createTaskRecord`, add:

```js
rejectedItemCount: 0,
```

Add function inside `createTaskStore`:

```js
async function writeRejectedItems(taskId, rejectedItems) {
  const entries = Array.isArray(rejectedItems) ? rejectedItems : []
  await writeRunArtifact(taskId, 'rejected-items', entries)
  await updateTask(taskId, (taskRecord) => {
    taskRecord.rejectedItemCount = entries.length
    return taskRecord
  })
}
```

Extend `buildRunArtifactUrls`:

```js
rejectedItemsUrl: buildPublicUrl(taskId, 'run/rejected-items.json'),
evidencePackageUrl: buildPublicUrl(taskId, 'run/evidence-package.json'),
```

In `getTask`, normalize old tasks:

```js
taskRecord.rejectedItemCount = Number.isInteger(taskRecord.rejectedItemCount)
  ? taskRecord.rejectedItemCount
  : 0
```

In `getTaskSummary` and `getTaskDetail`, expose:

```js
rejectedItemCount: taskRecord.rejectedItemCount ?? 0,
```

Return `writeRejectedItems` from `createTaskStore`.

- [ ] **Step 4: Run task-store tests**

Run:

```bash
bun test tests/task-store.test.js
```

Expected: PASS.

---

## Task 5: Process Detail Results Through Item Gate

**Files:**
- Modify: `src/agents/workflow.js`
- Modify: `tests/search-workflow.test.js`

- [ ] **Step 1: Add failing workflow test for accepted/rejected detail results**

Append to `tests/search-workflow.test.js`:

```js
test('workflow quality-gates detail items and persists accepted plus rejected decisions', async () => {
  await withTempDir(async (dataDir) => {
    const validatorCalls = []
    const taskStore = createTaskStore({
      dataDir,
      generateTaskId: () => 'task_incremental_gate',
    })
    const taskRecord = await taskStore.createTask({
      query: 'AI Agent 行业资讯',
      requestId: 'req_incremental_gate',
    })
    const workflowRunner = createWorkflowRunner({
      taskStore,
      sourceCatalog: {
        buildDiscoveryCommands() {
          return [
            {
              source: 'test',
              sourceKey: 'test.search',
              argv: ['opencli', 'test', 'search'],
              keyword: 'AI Agent',
              timeoutMs: 45000,
            },
          ]
        },
        parseDiscoveryOutput(commandRun) {
          return [
            {
              candidateId: 'cand_accept',
              source: 'test',
              sourceKey: commandRun.sourceKey,
              contentType: 'article',
              title: 'AI Agent 行业资讯',
              url: 'https://example.com/accept',
              discoveryCommandId: commandRun.commandId,
              raw: {},
            },
            {
              candidateId: 'cand_reject',
              source: 'test',
              sourceKey: commandRun.sourceKey,
              contentType: 'article',
              title: '无正文',
              url: 'https://example.com/reject',
              discoveryCommandId: commandRun.commandId,
              raw: {},
            },
          ]
        },
        buildDetailCommands(candidates) {
          return candidates.map((candidate) => ({
            source: 'test',
            sourceKey: 'test.detail',
            argv: ['opencli', 'test', 'detail', candidate.candidateId],
            candidateId: candidate.candidateId,
            targetRef: candidate.url,
            contentType: 'article',
            timeoutMs: 45000,
          }))
        },
        normalizeItems({ taskId, candidates, detailRuns, createItemId }) {
          return candidates.map((candidate) => {
            const detailRun = detailRuns.find((entry) => entry.candidateId === candidate.candidateId)
            const accepted = candidate.candidateId === 'cand_accept'

            return {
              itemId: createItemId(),
              taskId,
              source: 'test',
              sourceKey: candidate.sourceKey,
              contentType: 'article',
              title: accepted ? 'AI Agent 行业资讯' : '无正文',
              url: candidate.url,
              articleContent: accepted ? 'AI Agent 行业资讯 正文内容 '.repeat(20) : null,
              transcript: null,
              detailStatus: accepted ? 'succeeded' : 'missing',
              discoveryCommandId: candidate.discoveryCommandId,
              detailCommandIds: detailRun ? [detailRun.commandId] : [],
              rawRefs: { candidate: candidate.raw },
            }
          })
        },
      },
      planner: {
        async plan() {
          return {
            focusTopic: 'AI Agent',
            keywords: ['AI Agent 行业资讯'],
            sourcePlans: [
              {
                sourceKey: 'test.search',
                keywords: ['AI Agent 行业资讯'],
                discoveryLimit: 2,
              },
            ],
          }
        },
      },
      evaluator: {
        async evaluate() {
          return {
            isMatch: true,
            score: 0.9,
            problems: [],
            keywordAdvice: [],
            sourceAdvice: [],
            retryReason: '',
          }
        },
      },
      resultValidator: {
        async validate({ items, evidencePackage }) {
          validatorCalls.push({ itemCount: items.length, evidencePackage })
          return {
            isSatisfied: true,
            satisfactionScore: 0.9,
            coverageScore: 0.88,
            missingAspects: [],
            sourceGaps: [],
            retryKeywords: [],
            retrySourceAdvice: [],
            retryReason: '',
            decision: 'accept',
            validatorStage: 'test',
          }
        },
      },
      commandExecutor: {
        async execute(command) {
          if (command.phase === 'discovery') {
            return { stdout: '[]', stderr: '', exitCode: 0 }
          }

          return { stdout: '{}', stderr: '', exitCode: 0 }
        },
      },
      wikiCompiler: {
        async compile() {
          return {
            pages: [
              {
                title: 'Index',
                pageType: 'index',
                summary: 'Index',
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
    const detail = await taskStore.getTaskDetail(taskRecord.taskId)
    const rejectedItems = JSON.parse(
      await readFile(join(dataDir, 'tasks', taskRecord.taskId, 'run', 'rejected-items.json'), 'utf8')
    )

    expect(nextTaskRecord.itemIndex).toHaveLength(1)
    expect(nextTaskRecord.rejectedItemCount).toBe(1)
    expect(rejectedItems[0]).toEqual(
      expect.objectContaining({
        title: '无正文',
        reasons: expect.arrayContaining(['PRIMARY_CONTENT_MISSING']),
      })
    )
    expect(validatorCalls).toHaveLength(1)
    expect(validatorCalls[0].itemCount).toBe(1)
    expect(validatorCalls[0].evidencePackage.roundStats.acceptedItemCount).toBe(1)
    expect(detail.rejectedItemCount).toBe(1)
  })
})
```

- [ ] **Step 2: Run test and verify failure**

Run:

```bash
bun test tests/search-workflow.test.js
```

Expected: FAIL because workflow does not yet call the item quality gate or pass an evidence package.

- [ ] **Step 3: Modify `workflow.js` imports and runner dependencies**

Add imports:

```js
import { evaluateItemQuality } from '../lib/item-quality-gate.js'
import { buildResultEvidencePackage } from '../lib/result-evidence-package.js'
```

Extend `createWorkflowRunner` parameters:

```js
itemQualityGate = evaluateItemQuality,
buildEvidencePackage = buildResultEvidencePackage,
```

- [ ] **Step 4: Process completed candidate detail groups incrementally**

Extend `runWithConcurrency` so callers can run a side effect as each command finishes:

```js
async function runWithConcurrency(items, limit, worker, onResult = null) {
  const results = new Array(items.length)
  let cursor = 0

  async function next() {
    const index = cursor

    if (index >= items.length) {
      return
    }

    cursor += 1
    const result = await worker(items[index], index)
    results[index] = result

    if (typeof onResult === 'function') {
      await onResult(result, index)
    }

    await next()
  }

  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, () => next()))
  return results
}
```

Inside `runDetailNode`, replace the current “run all detail commands, then normalize all items” block with candidate-group incremental processing. A candidate may have more than one detail command, such as YouTube video metadata plus transcript, so gate the item only after all detail commands for that candidate have finished.

```js
const candidatesById = new Map(
  state.discoveryCandidates.map((candidate) => [candidate.candidateId, candidate])
)
const expectedDetailCountByCandidateId = state.detailCommands.reduce((accumulator, command) => {
  accumulator.set(command.candidateId, (accumulator.get(command.candidateId) ?? 0) + 1)
  return accumulator
}, new Map())
const completedDetailRunsByCandidateId = new Map()
const seenAcceptedUrls = new Set()
const acceptedItems = []
const rejectedItems = []
const detailRuns = []
let sideEffectQueue = Promise.resolve()

function enqueueDetailSideEffect(run) {
  sideEffectQueue = sideEffectQueue.then(run)
  return sideEffectQueue
}

async function processCompletedCandidate(commandRun) {
  const candidateId = commandRun.candidateId
  const candidate = candidatesById.get(candidateId)

  if (!candidate) {
    return
  }

  const candidateRuns = completedDetailRunsByCandidateId.get(candidateId) ?? []
  candidateRuns.push(commandRun)
  completedDetailRunsByCandidateId.set(candidateId, candidateRuns)

  if (candidateRuns.length < (expectedDetailCountByCandidateId.get(candidateId) ?? 0)) {
    return
  }

  const [item] = sourceCatalog.normalizeItems({
    taskId: state.taskId,
    candidates: [candidate],
    detailRuns: candidateRuns,
    createItemId,
    errors,
  })

  const gateResult = itemQualityGate({
    query: state.query,
    plan: state.activePlan,
    item,
    seenUrls: seenAcceptedUrls,
  })

  if (gateResult.accepted) {
    if (gateResult.url) {
      seenAcceptedUrls.add(gateResult.url)
    }
    acceptedItems.push(item)

    await taskStore.writeItems(state.taskId, [item])
    await taskStore.updateTask(state.taskId, (taskRecord) => {
      taskRecord.itemIndex = mergeItemIndex(acceptedItems)
      taskRecord.progress = {
        ...taskRecord.progress,
        detailDone: detailRuns.length,
        itemCount: acceptedItems.length,
      }
      return taskRecord
    })
    return
  }

  rejectedItems.push({
    itemId: item.itemId,
    source: item.source,
    sourceKey: item.sourceKey,
    contentType: item.contentType,
    title: item.title,
    url: item.url,
    detailStatus: item.detailStatus,
    score: gateResult.score,
    reasons: gateResult.reasons,
  })
}

await runWithConcurrency(
  state.detailCommands,
  detailConcurrency,
  async (command) => {
    const result = await commandExecutor.execute(command)
    const commandRun = {
      ...command,
      ...result,
      status: result.exitCode === 0 ? 'succeeded' : 'failed',
    }

    logWorkflowDebugInfo({
      message: 'workflow_command_completed',
      taskId: state.taskId,
      requestId: state.requestId,
      ...summarizeCommandRun(commandRun),
    })

    return commandRun
  },
  async (commandRun) => {
    await enqueueDetailSideEffect(async () => {
      detailRuns.push(commandRun)
      await processCompletedCandidate(commandRun)
    })
  }
)

await sideEffectQueue

for (const detailRun of detailRuns) {
  if (detailRun.status !== 'succeeded') {
    errors.push(
      createErrorEntry({
        command: detailRun,
        code: 'DETAIL_COMMAND_FAILED',
        message: detailRun.stderr || `Command exited with ${detailRun.exitCode}`,
      })
    )
  }
}

const retainedItems = acceptedItems
const retainedDiscoveryCommandIds = collectCommandIds(retainedItems, 'discoveryCommandId')
const retainedDetailCommandIds = collectCommandIds(retainedItems, 'detailCommandIds')
const persistedDiscoveryRuns = filterCommandRunsByIds(state.discoveryCommands, retainedDiscoveryCommandIds)
const persistedDetailRuns = filterCommandRunsByIds(detailRuns, retainedDetailCommandIds)

await taskStore.writePhaseCommands(state.taskId, 'discovery', persistedDiscoveryRuns)
await taskStore.writePhaseCommands(state.taskId, 'detail', persistedDetailRuns)
```

Before `markNodeFinished`, persist rejected decisions. Accepted markdown files have already been written incrementally by `taskStore.writeItems(state.taskId, [item])`.

```js
if (typeof taskStore.writeRejectedItems === 'function') {
  await taskStore.writeRejectedItems(state.taskId, rejectedItems)
}
```

Update `summary` in `markNodeFinished`:

```js
summary: {
  ...summarizeItems(retainedItems, finalStatus),
  rejectedItemCount: rejectedItems.length,
},
```

Return rejected items and evidence package:

```js
const evidencePackage = buildEvidencePackage({
  query: state.query,
  plan: state.activePlan,
  acceptedItems: retainedItems,
  rejectedItems,
  errors,
})

if (typeof taskStore.writeRunArtifact === 'function') {
  await taskStore.writeRunArtifact(state.taskId, 'evidence-package', evidencePackage)
}

return {
  detailRuns,
  items: retainedItems,
  itemIndex: mergeItemIndex(retainedItems),
  rejectedItems,
  evidencePackage,
  errors,
  finalStatus,
}
```

Add `rejectedItems` and `evidencePackage` to `workflowStateSchema`:

```js
rejectedItems: z.array(z.any()).default(() => []),
evidencePackage: z.any().nullable().default(null),
```

In `runTask` initial state:

```js
rejectedItems: [],
evidencePackage: null,
```

- [ ] **Step 5: Pass evidence package into result validator**

In `resultValidatorNode`, change validate call:

```js
validation = await resultValidator.validate({
  query: state.query,
  plan: state.activePlan,
  items: state.items,
  evidencePackage: state.evidencePackage,
  attempt,
  taskId: state.taskId,
  requestId: state.requestId,
})
```

- [ ] **Step 6: Run workflow tests**

Run:

```bash
bun test tests/search-workflow.test.js
```

Expected: PASS.

---

## Task 6: Make Validator Timeout a Degraded Path

**Files:**
- Modify: `src/agents/workflow.js`
- Modify: `tests/search-workflow.test.js`

- [ ] **Step 1: Add failing timeout degradation test**

Append to `tests/search-workflow.test.js`:

```js
test('workflow compiles wiki with warnings when result validator times out after useful items exist', async () => {
  await withTempDir(async (dataDir) => {
    const taskStore = createTaskStore({
      dataDir,
      generateTaskId: () => 'task_validator_timeout_degraded',
    })
    const taskRecord = await taskStore.createTask({
      query: 'AI Agent 行业资讯',
      requestId: 'req_validator_timeout_degraded',
    })
    const workflowRunner = createWorkflowRunner({
      taskStore,
      sourceCatalog: createSourceCatalog(),
      planner: {
        async plan() {
          return {
            focusTopic: 'AI Agent',
            keywords: ['AI Agent 行业资讯'],
            sourcePlans: [
              {
                sourceKey: '36kr.search',
                keywords: ['AI Agent 行业资讯'],
                discoveryLimit: 1,
              },
            ],
          }
        },
      },
      evaluator: {
        async evaluate() {
          return {
            isMatch: true,
            score: 0.9,
            problems: [],
            keywordAdvice: [],
            sourceAdvice: [],
            retryReason: '',
          }
        },
      },
      resultValidator: {
        async validate() {
          const error = new Error('Result validator timed out')
          error.code = 'RESULT_VALIDATOR_TIMEOUT'
          throw error
        },
      },
      commandExecutor: {
        async execute(command) {
          if (command.phase === 'discovery') {
            return {
              stdout: JSON.stringify([
                {
                  rank: 1,
                  title: 'AI Agent 行业资讯',
                  date: '2026-04-23',
                  url: 'https://36kr.com/p/1',
                },
              ]),
              stderr: '',
              exitCode: 0,
            }
          }

          return {
            stdout: JSON.stringify([
              { field: 'title', value: 'AI Agent 行业资讯' },
              { field: 'url', value: 'https://36kr.com/p/1' },
              { field: 'body', value: 'AI Agent 行业资讯 正文内容 '.repeat(20) },
            ]),
            stderr: '',
            exitCode: 0,
          }
        },
      },
      wikiCompiler: {
        async compile() {
          return {
            pages: [
              {
                title: 'Index',
                pageType: 'index',
                summary: 'Index',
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

    expect(nextTaskRecord.status).toBe('completed_with_errors')
    expect(nextTaskRecord.errors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: 'RESULT_VALIDATOR_TIMEOUT',
        }),
      ])
    )
    expect(nextTaskRecord.resultValidationAttempts.at(-1)).toEqual(
      expect.objectContaining({
        timedOut: true,
        decision: 'accept',
      })
    )
  })
})
```

- [ ] **Step 2: Run test and verify failure**

Run:

```bash
bun test tests/search-workflow.test.js
```

Expected: FAIL because validator timeout currently fails the task.

- [ ] **Step 3: Add degraded timeout handling**

In `resultValidatorNode`, replace the catch block with timeout-specific handling before rethrowing non-timeout errors:

```js
} catch (error) {
  if (error?.code === 'RESULT_VALIDATOR_TIMEOUT' && state.items.length > 0) {
    const timeoutAttempt = {
      attempt,
      isSatisfied: null,
      satisfactionScore: null,
      coverageScore: null,
      missingAspects: [],
      sourceGaps: [],
      retryKeywords: [],
      retrySourceAdvice: [],
      retryReason: error.message,
      decision: 'accept',
      timedOut: true,
      errorCode: error.code,
      errorMessage: error.message,
    }
    const nextValidationAttempts = [...state.resultValidationAttempts, timeoutAttempt]
    const errors = [
      ...state.errors,
      createErrorEntry({
        code: error.code,
        message: error.message,
      }),
    ]

    await markNodeFinished(state.taskId, {
      node: 'resultValidator',
      attempt,
      status: 'timed_out',
      phase: 'validating_results',
      taskStatus: 'validating_results',
      summary: {
        timedOut: true,
        nextAction: 'compileWiki',
      },
      errorCode: error.code,
      errorMessage: error.message,
      mutate(taskRecord) {
        taskRecord.resultValidationAttempts = nextValidationAttempts
        taskRecord.errors = errors
      },
    })

    logAgentDispatchFailed({
      agent: 'resultValidator',
      taskId: state.taskId,
      requestId: state.requestId,
      attempt,
      status: 'timed_out',
      code: error.code,
      detail: error.message,
    })

    return {
      resultValidationAttempts: nextValidationAttempts,
      errors,
      feedback: null,
    }
  }

  logAgentDispatchFailed({
    agent: 'resultValidator',
    taskId: state.taskId,
    requestId: state.requestId,
    attempt,
    status: error?.code?.endsWith('_TIMEOUT') ? 'timed_out' : 'failed',
    code: error?.code ?? 'RESULT_VALIDATOR_FAILED',
    detail: error?.message ?? 'Result validator failed',
  })
  throw error
}
```

In `routeAfterResultValidation`, allow timeout accept:

```js
if (latestValidation?.decision === 'accept') {
  return 'compileWiki'
}
```

This condition already exists; the timeout attempt above uses `decision: 'accept'`.

In `compileWikiNode`, preserve `completed_with_errors` when errors exist:

```js
const finalStatus =
  state.finalStatus === 'completed' && Array.isArray(state.errors) && state.errors.length > 0
    ? 'completed_with_errors'
    : state.finalStatus
```

Use `finalStatus` wherever the node currently uses `state.finalStatus` for `phase`, `taskStatus`, and return value.

- [ ] **Step 4: Run workflow tests**

Run:

```bash
bun test tests/search-workflow.test.js
```

Expected: PASS.

---

## Task 7: Full API and Regression Verification

**Files:**
- Modify: `tests/search-api.test.js` if response fixtures need `rejectedItemCount` or new artifact URLs.
- No production file changes unless tests expose a contract mismatch.

- [ ] **Step 1: Run full test suite**

Run:

```bash
bun test
```

Expected: PASS.

- [ ] **Step 2: Update API fixture tests if needed**

If `tests/search-api.test.js` fails because `getTaskDetail` now returns additional fields, update expected bodies to include:

```js
rejectedItemCount: 0,
artifacts: {
  inputUrl: 'https://smart-search.local/data/tasks/task_demo_001/run/input.json',
  planUrl: 'https://smart-search.local/data/tasks/task_demo_001/run/plan.json',
  planEvalUrl: 'https://smart-search.local/data/tasks/task_demo_001/run/plan-eval.json',
  traceUrl: 'https://smart-search.local/data/tasks/task_demo_001/run/trace.json',
  scoreUrl: 'https://smart-search.local/data/tasks/task_demo_001/run/score.json',
  reportUrl: 'https://smart-search.local/data/tasks/task_demo_001/run/report.md',
  rejectedItemsUrl: 'https://smart-search.local/data/tasks/task_demo_001/run/rejected-items.json',
  evidencePackageUrl: 'https://smart-search.local/data/tasks/task_demo_001/run/evidence-package.json',
},
```

- [ ] **Step 3: Run focused API tests**

Run:

```bash
bun test tests/search-api.test.js tests/task-store.test.js
```

Expected: PASS.

- [ ] **Step 4: Manual verification**

Start server:

```bash
bun run dev
```

Create a task:

```bash
curl -sS -X POST http://127.0.0.1:3000/api/search \
  -H 'Content-Type: application/json' \
  -d '{"query":"AI Agent 行业资讯和产品发布"}'
```

Poll status:

```bash
curl -sS http://127.0.0.1:3000/api/search/<taskId>
```

Inspect detail:

```bash
curl -sS http://127.0.0.1:3000/api/search/<taskId>/detail
```

Expected:
- `itemCount` counts accepted items.
- `rejectedItemCount` is present.
- `artifacts.evidencePackageUrl` points to `run/evidence-package.json`.
- `artifacts.rejectedItemsUrl` points to `run/rejected-items.json`.
- `resultValidationAttempts.at(-1).validatorStage` is `evidence_llm`, `rules`, `test`, or timeout-degraded depending on environment and stubs.

---

## Self-Review

- Spec coverage: The plan covers per-item quality gate, rejected persistence, evidence-package final validation, retry feedback, and validator timeout degradation.
- Placeholder scan: No unfinished marker text or open-ended implementation placeholders remain.
- Type consistency: New fields are consistently named `rejectedItems`, `rejectedItemCount`, `evidencePackage`, `rejectedItemsUrl`, and `evidencePackageUrl`.
- Scope check: The plan keeps the existing LangGraph shape but changes detail processing to gate each candidate as soon as that candidate's detail command group completes. Final `resultValidator` remains round-level and decides whether a new search round is needed.
