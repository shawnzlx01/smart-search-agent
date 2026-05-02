# LangGraph Harness Eval Loop Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在现有 LangGraph 搜索工作流上增加抓取后校验、run artifacts、trace/report 和 eval harness，使系统具备可展示的调度闭环与质量证据链。

**Architecture:** 保留现有 `planner -> evaluator -> crawl -> compile` LangGraph runtime，在 `runDetail` 和 `compileWiki` 之间插入 `resultValidator`，并将每次任务落盘为稳定的 run artifact bundle。任务详情接口继续作为主查询入口，新增 `resultValidationAttempts`、`traceEvents` 和 `artifacts` 字段；离线 benchmark 通过独立 eval runner 驱动同一套 workflow。

**Tech Stack:** Bun, Hono, LangGraph, LangChain/OpenAI, Zod, Bun test

---

> **Repo note:** 当前 checkout 没有 `.git` 元数据，因此本计划不包含 commit 步骤。若在真实 git clone 中执行，可在每个任务完成后补一条小粒度 commit。

## File Map

- `src/agents/result-validator.js`
  新增。封装抓取后 LLM 校验器，负责读取 query、plan、items，输出 `decision`、分数和重试建议。
- `src/lib/result-validation-rules.js`
  新增。实现抓取后确定性规则校验，先过滤明显不合格的结果，减少 LLM 调用。
- `src/agents/workflow.js`
  修改。新增 `resultValidator` 节点、状态字段、路由分支、artifact 同步逻辑和 trace 事件写入。
- `src/lib/task-store.js`
  修改。新增 `resultValidationAttempts`、`traceEvents` 字段和 run artifact 读写能力，并在 detail payload 中暴露 artifact URLs。
- `src/lib/run-report.js`
  新增。根据 task record 生成 `score.json` 和 `report.md` 所需的数据与 Markdown 文本。
- `src/lib/eval-runner.js`
  新增。批量加载 `evals/cases/*.json`，运行 workflow，并输出聚合评测结果。
- `src/scripts/run-evals.js`
  新增。CLI 入口，供 `bun run eval` 调用。
- `package.json`
  修改。增加 `eval` script。
- `evals/cases/*.json`
  新增。固定 benchmark case。
- `tests/result-validator.test.js`
  新增。覆盖抓取后规则短路、LLM prompt 内容和模型响应解析。
- `tests/search-workflow.test.js`
  修改。覆盖 `resultValidator` 重试/接受分支，以及 run artifact 文件写出。
- `tests/task-store.test.js`
  修改。覆盖 run artifact 读写和 detail payload 中的新字段。
- `tests/search-api.test.js`
  修改。覆盖 detail 接口返回 `resultValidationAttempts`、`traceEvents`、`artifacts`。
- `tests/eval-runner.test.js`
  新增。覆盖 benchmark 聚合指标和报告内容。

## Task 1: 定义抓取后校验契约

**Files:**
- Create: `src/lib/result-validation-rules.js`
- Create: `src/agents/result-validator.js`
- Test: `tests/result-validator.test.js`

- [ ] **Step 1: 先写抓取后校验的失败测试**

```js
import { expect, test } from 'bun:test'
import { createSourceCatalog } from '../src/lib/source-catalog.js'
import { createResultValidatorAgent } from '../src/agents/result-validator.js'

function createCapturingModelStub(response, calls) {
  return {
    withStructuredOutput() {
      return {
        async invoke(messages) {
          calls.push(messages)
          return response
        },
      }
    },
  }
}

test('result validator short-circuits on weak retained items before invoking the llm', async () => {
  const calls = []
  const validator = createResultValidatorAgent({
    sourceCatalog: createSourceCatalog(),
    model: createCapturingModelStub(
      {
        isSatisfied: true,
        satisfactionScore: 0.9,
        coverageScore: 0.9,
        missingAspects: [],
        sourceGaps: [],
        retryKeywords: [],
        retrySourceAdvice: [],
        retryReason: '',
        decision: 'accept',
      },
      calls
    ),
  })

  const result = await validator.validate({
    query: '2026 年 AI Agent 行业资讯与产品发布',
    plan: {
      focusTopic: 'AI Agent',
      keywords: ['AI Agent 行业资讯', 'AI Agent 产品发布'],
      sourcePlans: [
        {
          sourceKey: '36kr.search',
          keywords: ['AI Agent 行业资讯', 'AI Agent 产品发布'],
          discoveryLimit: 5,
        },
      ],
    },
    items: [
      {
        source: '36kr',
        sourceKey: '36kr.search',
        title: '只有标题，没有正文',
        url: 'https://36kr.com/p/1',
        detailStatus: 'missing',
      },
    ],
    attempt: 1,
  })

  expect(result).toEqual(
    expect.objectContaining({
      isSatisfied: false,
      decision: 'retry',
      validatorStage: 'rules',
      missingAspects: expect.arrayContaining(['有效正文不足']),
    })
  )
  expect(calls).toHaveLength(0)
})

test('result validator passes query plan items and availableSources into the llm prompt', async () => {
  const calls = []
  const validator = createResultValidatorAgent({
    sourceCatalog: createSourceCatalog(),
    model: createCapturingModelStub(
      {
        isSatisfied: true,
        satisfactionScore: 0.94,
        coverageScore: 0.9,
        missingAspects: [],
        sourceGaps: [],
        retryKeywords: [],
        retrySourceAdvice: [],
        retryReason: '',
        decision: 'accept',
      },
      calls
    ),
  })

  await validator.validate({
    query: '最近 AI Agent 方向有哪些行业资讯和产品发布',
    plan: {
      focusTopic: 'AI Agent',
      keywords: ['AI Agent 行业资讯', 'AI Agent 产品发布'],
      sourcePlans: [
        {
          sourceKey: '36kr.search',
          keywords: ['AI Agent 行业资讯', 'AI Agent 产品发布'],
          discoveryLimit: 5,
        },
      ],
    },
    items: [
      {
        source: '36kr',
        sourceKey: '36kr.search',
        title: 'AI Agent 行业落地加速',
        url: 'https://36kr.com/p/2',
        detailStatus: 'succeeded',
        content: '行业落地正文',
      },
      {
        source: '知乎',
        sourceKey: 'zhihu.search',
        title: 'AI Agent 产品观察',
        url: 'https://www.zhihu.com/question/1',
        detailStatus: 'succeeded',
        content: '产品观察正文',
      },
    ],
    attempt: 2,
  })

  expect(calls).toHaveLength(1)
  expect(calls[0][1].content).toContain('"query"')
  expect(calls[0][1].content).toContain('"plan"')
  expect(calls[0][1].content).toContain('"items"')
  expect(calls[0][1].content).toContain('"availableSources"')
  expect(calls[0][0].content).toContain('不要进行新的网页搜索')
})
```

- [ ] **Step 2: 运行测试，确认当前仓库里它们会失败**

Run: `bun test tests/result-validator.test.js`

Expected: FAIL，错误应至少包含以下之一：

- `Cannot find module '../src/agents/result-validator.js'`
- `createResultValidatorAgent is not defined`

- [ ] **Step 3: 实现规则校验器和抓取后 LLM 校验 agent**

`src/lib/result-validation-rules.js`

```js
import { hasPrimaryWikiContent } from './wiki-content.js'

function countBySource(items) {
  return items.reduce((accumulator, item) => {
    const key = item.sourceKey ?? item.source ?? 'unknown'
    accumulator.set(key, (accumulator.get(key) ?? 0) + 1)
    return accumulator
  }, new Map())
}

export function evaluateResultValidationRules({
  items,
  minPrimaryContentCount = 2,
  minUniqueSourceCount = 2,
} = {}) {
  const retainedItems = Array.isArray(items) ? items : []
  const primaryContentItems = retainedItems.filter((item) => hasPrimaryWikiContent(item))
  const sourceCounts = countBySource(primaryContentItems)
  const uniqueSourceCount = sourceCounts.size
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

  const scoreBase = Math.min(1, primaryContentItems.length / minPrimaryContentCount)
  const coverageScore =
    uniqueSourceCount === 0 ? 0 : Math.min(1, (scoreBase + uniqueSourceCount / minUniqueSourceCount) / 2)

  return {
    passed: problems.length === 0,
    coverageScore,
    problems,
    missingAspects,
    stats: {
      retainedCount: retainedItems.length,
      primaryContentCount: primaryContentItems.length,
      uniqueSourceCount,
    },
  }
}
```

`src/agents/result-validator.js`

```js
import { z } from 'zod'
import { createChatOpenAI } from '../lib/openai.js'
import { loadGptModelEnv } from '../lib/env.js'
import { withTimeout } from '../lib/promise-timeout.js'
import { evaluateResultValidationRules } from '../lib/result-validation-rules.js'

const resultValidationSchema = z.object({
  isSatisfied: z.boolean(),
  satisfactionScore: z.number().min(0).max(1),
  coverageScore: z.number().min(0).max(1),
  missingAspects: z.array(z.string()),
  sourceGaps: z.array(z.string()),
  retryKeywords: z.array(z.string()),
  retrySourceAdvice: z.array(z.string()),
  retryReason: z.string(),
  decision: z.enum(['accept', 'retry', 'fail']),
})

function buildPrompt({ query, plan, items, sourceCatalog }) {
  const availableSources = sourceCatalog.listDiscoverySources().map((source) => ({
    sourceKey: source.sourceKey,
    description: source.description,
    contentType: source.contentType,
  }))

  return [
    {
      role: 'system',
      content: `你是抓取结果校验 agent。你只评估当前 items 是否满足 query，不要进行新的网页搜索，不要补写完整计划。

输出规则：
- 如果当前数据足够支撑后续总结，decision=accept
- 如果当前数据明显缺维度但仍有重试价值，decision=retry
- 如果当前数据不满足要求且已无合理重试空间，decision=fail`,
    },
    {
      role: 'user',
      content: JSON.stringify(
        {
          query,
          plan,
          items,
          availableSources,
        },
        null,
        2
      ),
    },
  ]
}

export function createResultValidatorAgent({
  sourceCatalog,
  model = createChatOpenAI(),
  timeoutMs = loadGptModelEnv().timeoutMs,
} = {}) {
  async function validate({ query, plan, items, attempt = null }) {
    const rules = evaluateResultValidationRules({ items })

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

    const runnable = model.withStructuredOutput(resultValidationSchema)
    const response = await withTimeout(() => runnable.invoke(buildPrompt({ query, plan, items, sourceCatalog })), {
      timeoutMs,
      onTimeout: () => {
        const error = new Error(`Result validator invocation timed out after ${timeoutMs}ms`)
        error.code = 'RESULT_VALIDATOR_TIMEOUT'
        return error
      },
    })

    return {
      ...resultValidationSchema.parse(response),
      validatorStage: 'llm',
      attempt,
      stats: rules.stats,
    }
  }

  return {
    validate,
  }
}
```

- [ ] **Step 4: 运行测试，确认抓取后校验契约已建立**

Run: `bun test tests/result-validator.test.js`

Expected: PASS，两个测试都通过。

## Task 2: 将 resultValidator 接入 LangGraph 工作流

**Files:**
- Modify: `src/agents/workflow.js`
- Modify: `tests/search-workflow.test.js`

- [ ] **Step 1: 先写工作流级失败测试，覆盖 resultValidator 的 retry 和 accept 分支**

在 `tests/search-workflow.test.js` 里追加以下测试：

```js
test('workflow retries after result validation rejects crawled items and then completes', async () => {
  await withTempDir(async (dataDir) => {
    const taskStore = createTaskStore({
      dataDir,
      publicBaseUrl: 'https://smart-search.local',
      generateTaskId: () => 'task_result_validation_retry',
    })
    const taskRecord = await taskStore.createTask({
      query: 'AI Agent 行业资讯和产品发布',
      requestId: 'req_result_validation_retry',
    })
    const workflowRunner = createWorkflowRunner({
      taskStore,
      sourceCatalog: createSourceCatalog(),
      planner: {
        async plan({ attempt }) {
          return {
            focusTopic: 'AI Agent',
            keywords: attempt === 1 ? ['AI Agent 行业资讯'] : ['AI Agent 行业资讯', 'AI Agent 产品发布'],
            sourcePlans: [
              {
                sourceKey: '36kr.search',
                keywords: attempt === 1 ? ['AI Agent 行业资讯'] : ['AI Agent 行业资讯', 'AI Agent 产品发布'],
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
            score: 0.95,
            problems: [],
            keywordAdvice: [],
            sourceAdvice: [],
            retryReason: '',
          }
        },
      },
      resultValidator: {
        async validate({ attempt }) {
          return attempt === 1
            ? {
                isSatisfied: false,
                satisfactionScore: 0.45,
                coverageScore: 0.5,
                missingAspects: ['缺少产品发布维度'],
                sourceGaps: ['来源单一'],
                retryKeywords: ['AI Agent 产品发布'],
                retrySourceAdvice: ['继续使用 36kr.search 补产品发布关键词'],
                retryReason: '抓取结果未覆盖产品发布维度',
                decision: 'retry',
                validatorStage: 'llm',
              }
            : {
                isSatisfied: true,
                satisfactionScore: 0.93,
                coverageScore: 0.91,
                missingAspects: [],
                sourceGaps: [],
                retryKeywords: [],
                retrySourceAdvice: [],
                retryReason: '',
                decision: 'accept',
                validatorStage: 'llm',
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
                  title: 'AI Agent 行业进入落地期',
                  date: '2026-04-23',
                  url: 'https://36kr.com/p/1234567890',
                },
              ]),
              stderr: '',
              exitCode: 0,
            }
          }

          return {
            stdout: JSON.stringify([
              { field: 'title', value: 'AI Agent 行业进入落地期' },
              { field: 'author', value: '时氪分享' },
              { field: 'date', value: '2026-04-23 11:13' },
              { field: 'url', value: 'https://36kr.com/p/1234567890' },
              { field: 'body', value: '这是文章正文内容' },
            ]),
            stderr: '',
            exitCode: 0,
          }
        },
      },
      wikiCompiler: {
        async compile() {
          return {
            evidence: [],
            pages: [
              {
                title: 'Index',
                pageType: 'index',
                summary: 'Wiki entry page',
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

    expect(nextTaskRecord.status).toBe('completed')
    expect(nextTaskRecord.retryCount).toBe(1)
    expect(nextTaskRecord.resultValidationAttempts).toHaveLength(2)
    expect(nextTaskRecord.nodeHistory.map((entry) => entry.node)).toEqual(
      expect.arrayContaining(['resultValidator'])
    )
  })
})
```

- [ ] **Step 2: 运行工作流测试，确认 resultValidator 尚未接入前它们会失败**

Run: `bun test tests/search-workflow.test.js`

Expected: FAIL，错误应至少包含以下之一：

- `resultValidator is not a function`
- `resultValidationAttempts` 为 `undefined`
- `nodeHistory` 中不包含 `resultValidator`

- [ ] **Step 3: 修改 workflow 状态、节点和路由，让抓取后校验参与控制流**

在 `src/agents/workflow.js` 中做以下核心改动：

```js
import { createResultValidatorAgent } from './result-validator.js'

const workflowStateSchema = new StateSchema({
  taskId: z.string(),
  requestId: z.string().nullable().default(null),
  query: z.string(),
  retryCount: z.number().int().default(0),
  maxRetryCount: z.number().int().default(2),
  continueWithoutEvaluation: z.boolean().default(false),
  feedback: z.any().nullable().default(null),
  plannerAttempts: z.array(z.any()).default(() => []),
  evaluationAttempts: z.array(z.any()).default(() => []),
  resultValidationAttempts: z.array(z.any()).default(() => []),
  activePlan: z.any().nullable().default(null),
  discoveryCommands: z.array(z.any()).default(() => []),
  discoveryCandidates: z.array(z.any()).default(() => []),
  detailCommands: z.array(z.any()).default(() => []),
  detailRuns: z.array(z.any()).default(() => []),
  items: z.array(z.any()).default(() => []),
  itemIndex: z.array(z.any()).default(() => []),
  traceEvents: z.array(z.any()).default(() => []),
  errors: z.array(z.any()).default(() => []),
  finalStatus: z.string().default('queued'),
})

function summarizeResultValidation(validation, nextAction, retryCount) {
  return {
    isSatisfied: validation?.isSatisfied ?? false,
    satisfactionScore: validation?.satisfactionScore ?? null,
    coverageScore: validation?.coverageScore ?? null,
    decision: validation?.decision ?? 'fail',
    retryReason: validation?.retryReason ?? '',
    retryCount,
    nextAction,
  }
}

async function resultValidatorNode(state) {
  const attempt = state.resultValidationAttempts.length + 1
  await markNodeStarted(state.taskId, {
    node: 'resultValidator',
    attempt,
    phase: 'validating_results',
    status: 'validating_results',
  })

  const validation = await resultValidator.validate({
    query: state.query,
    plan: state.activePlan,
    items: state.items,
    attempt,
    taskId: state.taskId,
    requestId: state.requestId,
  })

  const shouldRetry = validation.decision === 'retry'
  const nextRetryCount = shouldRetry ? state.retryCount + 1 : state.retryCount
  const nextAction =
    validation.decision === 'accept'
      ? 'compileWiki'
      : shouldRetry && nextRetryCount <= state.maxRetryCount
        ? 'planner'
        : 'failTask'

  const nextAttempts = [...state.resultValidationAttempts, { attempt, ...validation }]

  await markNodeFinished(state.taskId, {
    node: 'resultValidator',
    attempt,
    status: 'completed',
    phase: 'validating_results',
    taskStatus: 'validating_results',
    summary: summarizeResultValidation(validation, nextAction, nextRetryCount),
    mutate(taskRecord) {
      taskRecord.retryCount = nextRetryCount
      taskRecord.resultValidationAttempts = nextAttempts
    },
  })

  return {
    resultValidationAttempts: nextAttempts,
    retryCount: nextRetryCount,
  }
}

function routeAfterResultValidation(state) {
  const latestValidation = state.resultValidationAttempts.at(-1)

  if (latestValidation?.decision === 'accept') {
    return 'compileWiki'
  }

  if (latestValidation?.decision === 'retry' && state.retryCount <= state.maxRetryCount) {
    return 'planner'
  }

  return 'failTask'
}
```

并将 graph 构造更新为：

```js
const graph = new StateGraph(workflowStateSchema)
  .addNode('planner', plannerNode)
  .addNode('evaluator', evaluatorNode)
  .addNode('buildDiscoveryCommands', buildDiscoveryCommandsNode)
  .addNode('runDiscovery', runDiscoveryNode)
  .addNode('buildDetailCommands', buildDetailCommandsNode)
  .addNode('runDetail', runDetailNode)
  .addNode('resultValidator', resultValidatorNode)
  .addNode('compileWiki', compileWikiNode)
  .addNode('failTask', failTaskNode)
  .addEdge(START, 'planner')
  .addEdge('planner', 'evaluator')
  .addConditionalEdges('evaluator', routeAfterEvaluation, [
    'planner',
    'buildDiscoveryCommands',
    'failTask',
  ])
  .addEdge('buildDiscoveryCommands', 'runDiscovery')
  .addEdge('runDiscovery', 'buildDetailCommands')
  .addEdge('buildDetailCommands', 'runDetail')
  .addEdge('runDetail', 'resultValidator')
  .addConditionalEdges('resultValidator', routeAfterResultValidation, [
    'planner',
    'compileWiki',
    'failTask',
  ])
  .addEdge('compileWiki', END)
  .addEdge('failTask', END)
  .compile()
```

- [ ] **Step 4: 重新运行工作流测试，确认新节点已经接管抓取后闭环**

Run: `bun test tests/search-workflow.test.js`

Expected: PASS，新增 `resultValidator` 场景通过，且原有 planner/evaluator 场景不回归。

## Task 3: 持久化 run artifacts，并把结果暴露到 task detail

**Files:**
- Modify: `src/lib/task-store.js`
- Modify: `tests/task-store.test.js`
- Modify: `tests/search-api.test.js`

- [ ] **Step 1: 先写 task store 和 API detail 的失败测试**

在 `tests/task-store.test.js` 中追加：

```js
test('task store exposes run artifact urls in task detail', async () => {
  await withTempDir(async (dataDir) => {
    const taskStore = createTaskStore({
      dataDir,
      publicBaseUrl: 'https://smart-search.local',
      generateTaskId: () => 'task_with_artifacts',
    })
    await taskStore.createTask({
      query: 'AI Agent 行业资讯',
      requestId: 'req_artifacts',
    })

    await taskStore.writeRunArtifact('task_with_artifacts', 'trace', [
      {
        eventId: 'evt_1',
        node: 'planner',
        status: 'completed',
      },
    ])
    await taskStore.writeRunArtifact('task_with_artifacts', 'report', '# Demo Report\n', 'text')

    await taskStore.updateTask('task_with_artifacts', (taskRecord) => {
      taskRecord.resultValidationAttempts = [
        {
          attempt: 1,
          decision: 'accept',
          satisfactionScore: 0.9,
        },
      ]
      taskRecord.traceEvents = [
        {
          eventId: 'evt_1',
          node: 'planner',
          status: 'completed',
        },
      ]
      return taskRecord
    })

    const detail = await taskStore.getTaskDetail('task_with_artifacts')

    expect(detail.resultValidationAttempts).toEqual([
      expect.objectContaining({
        attempt: 1,
        decision: 'accept',
      }),
    ])
    expect(detail.traceEvents).toEqual([
      expect.objectContaining({
        eventId: 'evt_1',
        node: 'planner',
      }),
    ])
    expect(detail.artifacts.reportUrl).toBe(
      'https://smart-search.local/data/tasks/task_with_artifacts/run/report.md'
    )
  })
})
```

在 `tests/search-api.test.js` 的 detail 响应场景中，将 mock 返回值和断言补成：

```js
resultValidationAttempts: [
  {
    attempt: 1,
    decision: 'accept',
    satisfactionScore: 0.92,
  },
],
traceEvents: [
  {
    eventId: 'evt_result_1',
    node: 'resultValidator',
    status: 'completed',
    decision: 'accept',
  },
],
artifacts: {
  planUrl: 'https://smart-search.local/data/tasks/task_demo_001/run/plan.json',
  planEvalUrl: 'https://smart-search.local/data/tasks/task_demo_001/run/plan-eval.json',
  resultValidationUrl: 'https://smart-search.local/data/tasks/task_demo_001/run/result-validation.json',
  traceUrl: 'https://smart-search.local/data/tasks/task_demo_001/run/trace.json',
  scoreUrl: 'https://smart-search.local/data/tasks/task_demo_001/run/score.json',
  reportUrl: 'https://smart-search.local/data/tasks/task_demo_001/run/report.md',
},
```

- [ ] **Step 2: 运行 task store 和 API 测试，确认新增字段还不存在**

Run: `bun test tests/task-store.test.js tests/search-api.test.js`

Expected: FAIL，错误应至少包含以下之一：

- `taskStore.writeRunArtifact is not a function`
- `detail.resultValidationAttempts` 为 `undefined`
- `detail.artifacts` 为 `undefined`

- [ ] **Step 3: 在 task store 中新增 artifact 读写和 detail 字段**

在 `src/lib/task-store.js` 中增加如下能力：

```js
function createTaskRecord({ taskId, query, requestId, now }) {
  return {
    taskId,
    query,
    status: 'queued',
    createdAt: now,
    updatedAt: now,
    startedAt: null,
    finishedAt: null,
    requestId,
    retryCount: 0,
    maxRetryCount: 2,
    plannerAttempts: [],
    evaluationAttempts: [],
    resultValidationAttempts: [],
    activePlan: null,
    discoveryCommands: [],
    detailCommands: [],
    progress: cloneProgress(),
    nodeHistory: [],
    traceEvents: [],
    activeNode: null,
    lastEventAt: now,
    itemIndex: [],
    errors: [],
  }
}

function getRunDir(taskId) {
  return join(getTaskDir(taskId), 'run')
}

function getRunArtifactPath(taskId, fileName) {
  return join(getRunDir(taskId), fileName)
}

async function writeRunArtifact(taskId, name, value, format = 'json') {
  const fileName = format === 'text' ? `${name}.md` : `${name}.json`
  const artifactPath = getRunArtifactPath(taskId, fileName)

  if (format === 'text') {
    await writeText(artifactPath, value)
  } else {
    await writeJson(artifactPath, value)
  }

  return buildPublicUrl(taskId, `run/${fileName}`)
}

function buildRunArtifactUrls(taskId) {
  return {
    planUrl: buildPublicUrl(taskId, 'run/plan.json'),
    planEvalUrl: buildPublicUrl(taskId, 'run/plan-eval.json'),
    resultValidationUrl: buildPublicUrl(taskId, 'run/result-validation.json'),
    traceUrl: buildPublicUrl(taskId, 'run/trace.json'),
    scoreUrl: buildPublicUrl(taskId, 'run/score.json'),
    reportUrl: buildPublicUrl(taskId, 'run/report.md'),
  }
}
```

并在 `getTask` / `updateTask` / `getTaskDetail` 中统一补齐新字段：

```js
taskRecord.resultValidationAttempts = Array.isArray(taskRecord.resultValidationAttempts)
  ? taskRecord.resultValidationAttempts
  : []
taskRecord.traceEvents = Array.isArray(taskRecord.traceEvents) ? taskRecord.traceEvents : []
```

`getTaskDetail` 返回值追加：

```js
return {
  ...taskRecord,
  progress: cloneProgress(taskRecord.progress),
  nodeHistory: Array.isArray(taskRecord.nodeHistory) ? taskRecord.nodeHistory : [],
  traceEvents: Array.isArray(taskRecord.traceEvents) ? taskRecord.traceEvents : [],
  resultValidationAttempts: Array.isArray(taskRecord.resultValidationAttempts)
    ? taskRecord.resultValidationAttempts
    : [],
  activeNode: taskRecord.activeNode ?? null,
  lastEventAt: taskRecord.lastEventAt ?? null,
  planSummary: buildPlanSummary(taskRecord),
  errorCount: taskRecord.errors.length,
  itemCount: taskRecord.itemIndex.length,
  artifacts: buildRunArtifactUrls(taskId),
  wiki: {
    indexUrl: manifest?.entryPage?.publicUrl ?? null,
    overviewUrl: manifest?.overviewPage?.publicUrl ?? null,
    pageCount: manifest?.pageCount ?? 0,
    pages: Array.isArray(manifest?.pages)
      ? manifest.pages.map((page) => ({
          title: page.title,
          pageType: page.pageType,
          url: page.publicUrl,
        }))
      : [],
  },
  raw: {
    pages: await listRawPages(taskId),
  },
  wikiCompileError,
}
```

别忘了在 `return` 暴露 `writeRunArtifact`：

```js
return {
  appendError,
  createTask,
  getTask,
  getTaskDetail,
  getTaskDir,
  getWikiDir,
  getTaskSummary,
  getTaskPath,
  updateTask,
  writeRunArtifact,
  writeWikiArtifacts,
  writeItems,
  writePhaseCommands,
}
```

- [ ] **Step 4: 重新运行 task store 和 API 测试**

Run: `bun test tests/task-store.test.js tests/search-api.test.js`

Expected: PASS，detail payload 现在返回 `resultValidationAttempts`、`traceEvents` 和 `artifacts`。

## Task 4: 写出 trace、score 和 Markdown 报告

**Files:**
- Create: `src/lib/run-report.js`
- Modify: `src/agents/workflow.js`
- Modify: `tests/search-workflow.test.js`

- [ ] **Step 1: 先写 workflow artifact 的失败测试**

在 `tests/search-workflow.test.js` 的成功工作流场景里，补充对 `run/` 目录的断言：

```js
const planArtifact = JSON.parse(
  await readFile(join(taskDir, 'run', 'plan.json'), 'utf8')
)
const planEvalArtifact = JSON.parse(
  await readFile(join(taskDir, 'run', 'plan-eval.json'), 'utf8')
)
const resultValidationArtifact = JSON.parse(
  await readFile(join(taskDir, 'run', 'result-validation.json'), 'utf8')
)
const traceArtifact = JSON.parse(
  await readFile(join(taskDir, 'run', 'trace.json'), 'utf8')
)
const scoreArtifact = JSON.parse(
  await readFile(join(taskDir, 'run', 'score.json'), 'utf8')
)
const reportArtifact = await readFile(join(taskDir, 'run', 'report.md'), 'utf8')

expect(planArtifact.focusTopic).toBe('AI Agent')
expect(planEvalArtifact.isMatch).toBe(true)
expect(resultValidationArtifact.decision).toBe('accept')
expect(traceArtifact.map((entry) => entry.node)).toEqual(
  expect.arrayContaining(['planner', 'evaluator', 'resultValidator'])
)
expect(scoreArtifact).toEqual(
  expect.objectContaining({
    finalStatus: 'completed',
    retryCount: 0,
  })
)
expect(reportArtifact).toContain('## 调度时间线')
expect(reportArtifact).toContain('## 抓取后校验')
```

- [ ] **Step 2: 运行 workflow 测试，确认 artifact 文件还没有生成**

Run: `bun test tests/search-workflow.test.js`

Expected: FAIL，错误应至少包含以下之一：

- `ENOENT: no such file or directory, open '.../run/plan.json'`
- `ENOENT: no such file or directory, open '.../run/report.md'`

- [ ] **Step 3: 实现 trace 事件、score 计算和 Markdown 报告生成**

创建 `src/lib/run-report.js`：

```js
function findLatestCompleted(attempts = []) {
  return Array.isArray(attempts) && attempts.length > 0 ? attempts[attempts.length - 1] : null
}

export function buildRunScore(taskRecord) {
  const latestPlanEval = findLatestCompleted(taskRecord.evaluationAttempts)
  const latestResultValidation = findLatestCompleted(taskRecord.resultValidationAttempts)

  return {
    taskId: taskRecord.taskId,
    finalStatus: taskRecord.status,
    retryCount: taskRecord.retryCount,
    plannerAttemptCount: taskRecord.plannerAttempts.length,
    planPassRate: latestPlanEval?.isMatch ? 1 : 0,
    postCrawlPassRate: latestResultValidation?.decision === 'accept' ? 1 : 0,
    itemCount: taskRecord.itemIndex.length,
    errorCount: taskRecord.errors.length,
    satisfactionScore: latestResultValidation?.satisfactionScore ?? null,
    coverageScore: latestResultValidation?.coverageScore ?? null,
  }
}

export function renderRunReport(taskRecord) {
  const latestPlan = findLatestCompleted(taskRecord.plannerAttempts)
  const latestPlanEval = findLatestCompleted(taskRecord.evaluationAttempts)
  const latestResultValidation = findLatestCompleted(taskRecord.resultValidationAttempts)

  const timeline = (taskRecord.traceEvents ?? [])
    .map((event) => `- ${event.node} | ${event.status} | ${event.startedAt ?? 'n/a'} -> ${event.finishedAt ?? 'n/a'}`)
    .join('\n')

  return [
    `# Task ${taskRecord.taskId} Run Report`,
    '',
    '## 用户查询',
    '',
    taskRecord.query,
    '',
    '## 规划结果',
    '',
    `- focusTopic: ${latestPlan?.focusTopic ?? 'n/a'}`,
    `- keywords: ${(latestPlan?.keywords ?? []).join('、')}`,
    '',
    '## 计划评估',
    '',
    `- isMatch: ${latestPlanEval?.isMatch ?? 'n/a'}`,
    `- retryReason: ${latestPlanEval?.retryReason ?? ''}`,
    '',
    '## 抓取后校验',
    '',
    `- decision: ${latestResultValidation?.decision ?? 'n/a'}`,
    `- satisfactionScore: ${latestResultValidation?.satisfactionScore ?? 'n/a'}`,
    `- coverageScore: ${latestResultValidation?.coverageScore ?? 'n/a'}`,
    `- retryReason: ${latestResultValidation?.retryReason ?? ''}`,
    '',
    '## 调度时间线',
    '',
    timeline,
    '',
  ].join('\n')
}
```

然后在 `src/agents/workflow.js` 中增加 trace 和 artifact 同步逻辑：

```js
import { buildRunScore, renderRunReport } from '../lib/run-report.js'

function createTraceEvent({
  taskId,
  node,
  attempt = null,
  status,
  startedAt = null,
  finishedAt = null,
  decision = null,
  summary = null,
} = {}) {
  return {
    eventId: `evt_${crypto.randomUUID().slice(0, 8)}`,
    taskId,
    node,
    attempt,
    status,
    startedAt,
    finishedAt,
    decision,
    summary,
  }
}

async function syncRunArtifacts(taskId) {
  const taskRecord = await taskStore.getTask(taskId)

  if (!taskRecord) {
    return
  }

  const latestPlan = taskRecord.plannerAttempts.at(-1) ?? null
  const latestPlanEval = taskRecord.evaluationAttempts.at(-1) ?? null
  const latestResultValidation = taskRecord.resultValidationAttempts.at(-1) ?? null

  await taskStore.writeRunArtifact(taskId, 'input', {
    taskId: taskRecord.taskId,
    query: taskRecord.query,
    requestId: taskRecord.requestId,
  })

  if (latestPlan) {
    await taskStore.writeRunArtifact(taskId, 'plan', latestPlan)
  }

  if (latestPlanEval) {
    await taskStore.writeRunArtifact(taskId, 'plan-eval', latestPlanEval)
  }

  if (latestResultValidation) {
    await taskStore.writeRunArtifact(taskId, 'result-validation', latestResultValidation)
  }

  await taskStore.writeRunArtifact(taskId, 'trace', taskRecord.traceEvents ?? [])
  await taskStore.writeRunArtifact(taskId, 'score', buildRunScore(taskRecord))
  await taskStore.writeRunArtifact(taskId, 'report', renderRunReport(taskRecord), 'text')
}
```

并在 `markNodeStarted` / `markNodeFinished` 中维护 `traceEvents`：

```js
taskRecord.traceEvents.push(
  createTraceEvent({
    taskId,
    node,
    attempt,
    status: 'started',
    startedAt,
  })
)
```

```js
taskRecord.traceEvents.push(
  createTraceEvent({
    taskId,
    node,
    attempt,
    status,
    startedAt: null,
    finishedAt,
    decision: summary?.decision ?? null,
    summary,
  })
)
```

最后，在每个关键节点成功结束后和 `runTask` 完成后调用：

```js
await syncRunArtifacts(state.taskId)
```

- [ ] **Step 4: 重新运行 workflow 测试，确认 run artifacts 已经生成**

Run: `bun test tests/search-workflow.test.js`

Expected: PASS，`run/plan.json`、`run/plan-eval.json`、`run/result-validation.json`、`run/trace.json`、`run/score.json`、`run/report.md` 都被写出。

## Task 5: 增加固定 benchmark 的 eval runner

**Files:**
- Create: `src/lib/eval-runner.js`
- Create: `src/scripts/run-evals.js`
- Create: `evals/cases/ai-agent-industry-news.json`
- Create: `evals/cases/openai-model-release-watch.json`
- Modify: `package.json`
- Test: `tests/eval-runner.test.js`

- [ ] **Step 1: 先写 eval runner 的失败测试**

创建 `tests/eval-runner.test.js`：

```js
import { expect, test } from 'bun:test'
import { createEvalRunner } from '../src/lib/eval-runner.js'

test('eval runner aggregates case scores and renders markdown summary', async () => {
  const runner = createEvalRunner({
    loadCases: async () => [
      {
        caseId: 'case_ai_agent_news',
        query: 'AI Agent 行业资讯和产品发布',
        minEvidenceCount: 1,
      },
      {
        caseId: 'case_openai_release',
        query: 'OpenAI 最近模型发布与评测',
        minEvidenceCount: 1,
      },
    ],
    runCase: async (evalCase) => ({
      caseId: evalCase.caseId,
      taskId: `task_${evalCase.caseId}`,
      finalStatus: 'completed',
      itemCount: 2,
      errorCount: 0,
      latestPlanEvaluation: { isMatch: true },
      latestResultValidation: {
        decision: 'accept',
        coverageScore: 0.91,
        satisfactionScore: 0.94,
      },
    }),
  })

  const result = await runner.runAll()

  expect(result.summary).toEqual(
    expect.objectContaining({
      caseCount: 2,
      planPassRate: 1,
      postCrawlPassRate: 1,
      avgCoverageScore: 0.91,
    })
  )
  expect(result.markdown).toContain('# Eval Report')
  expect(result.markdown).toContain('case_ai_agent_news')
})
```

- [ ] **Step 2: 运行 eval runner 测试，确认相关模块还不存在**

Run: `bun test tests/eval-runner.test.js`

Expected: FAIL，错误应至少包含以下之一：

- `Cannot find module '../src/lib/eval-runner.js'`
- `createEvalRunner is not defined`

- [ ] **Step 3: 实现 eval runner、CLI 脚本和 benchmark cases**

`src/lib/eval-runner.js`

```js
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

async function readCaseFiles(casesDir) {
  const entries = (await readdir(casesDir)).filter((entry) => entry.endsWith('.json')).sort()

  return Promise.all(
    entries.map(async (entry) => {
      const text = await readFile(join(casesDir, entry), 'utf8')
      return JSON.parse(text)
    })
  )
}

function average(values) {
  if (values.length === 0) {
    return 0
  }

  return Number((values.reduce((sum, value) => sum + value, 0) / values.length).toFixed(2))
}

function renderMarkdown(summary, results) {
  const rows = results
    .map(
      (result) =>
        `- ${result.caseId} | status=${result.finalStatus} | postCrawl=${result.latestResultValidation?.decision ?? 'n/a'} | coverage=${result.latestResultValidation?.coverageScore ?? 'n/a'}`
    )
    .join('\n')

  return [
    '# Eval Report',
    '',
    `- caseCount: ${summary.caseCount}`,
    `- planPassRate: ${summary.planPassRate}`,
    `- postCrawlPassRate: ${summary.postCrawlPassRate}`,
    `- avgCoverageScore: ${summary.avgCoverageScore}`,
    `- avgSatisfactionScore: ${summary.avgSatisfactionScore}`,
    '',
    '## Cases',
    '',
    rows,
    '',
  ].join('\n')
}

export function createEvalRunner({
  casesDir = join(process.cwd(), 'evals', 'cases'),
  reportsDir = join(process.cwd(), 'evals', 'reports'),
  loadCases = () => readCaseFiles(casesDir),
  runCase,
  now = () => new Date().toISOString().replaceAll(':', '-'),
} = {}) {
  async function runAll() {
    const cases = await loadCases()
    const results = []

    for (const evalCase of cases) {
      results.push(await runCase(evalCase))
    }

    const summary = {
      caseCount: results.length,
      planPassRate: average(results.map((result) => (result.latestPlanEvaluation?.isMatch ? 1 : 0))),
      postCrawlPassRate: average(
        results.map((result) => (result.latestResultValidation?.decision === 'accept' ? 1 : 0))
      ),
      avgCoverageScore: average(
        results
          .map((result) => result.latestResultValidation?.coverageScore)
          .filter((value) => typeof value === 'number')
      ),
      avgSatisfactionScore: average(
        results
          .map((result) => result.latestResultValidation?.satisfactionScore)
          .filter((value) => typeof value === 'number')
      ),
    }

    const markdown = renderMarkdown(summary, results)
    const stamp = now()

    await mkdir(reportsDir, { recursive: true })
    await writeFile(join(reportsDir, `${stamp}.json`), JSON.stringify({ summary, results }, null, 2))
    await writeFile(join(reportsDir, `${stamp}.md`), markdown)

    return {
      summary,
      results,
      markdown,
    }
  }

  return {
    runAll,
  }
}
```

`src/scripts/run-evals.js`

```js
import { createSearchService } from '../services/search-service.js'
import { createEvalRunner } from '../lib/eval-runner.js'

async function waitForTask(searchService, taskId, maxAttempts = 120) {
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const detail = await searchService.getTaskDetail(taskId)

    if (detail && ['completed', 'completed_with_errors', 'failed'].includes(detail.status)) {
      return detail
    }

    await Bun.sleep(250)
  }

  throw new Error(`EVAL_TASK_TIMEOUT:${taskId}`)
}

const searchService = createSearchService()
const runner = createEvalRunner({
  async runCase(evalCase) {
    const task = await searchService.createTask({
      query: evalCase.query,
      requestId: `eval_${evalCase.caseId}`,
    })
    const detail = await waitForTask(searchService, task.taskId)

    return {
      caseId: evalCase.caseId,
      taskId: task.taskId,
      finalStatus: detail.status,
      itemCount: detail.itemCount,
      errorCount: detail.errorCount,
      latestPlanEvaluation: detail.evaluationAttempts?.at(-1) ?? null,
      latestResultValidation: detail.resultValidationAttempts?.at(-1) ?? null,
    }
  },
})

const result = await runner.runAll()
console.log(JSON.stringify(result.summary, null, 2))
```

`package.json`

```json
{
  "scripts": {
    "dev": "bun --watch --no-clear-screen src/index.js",
    "test": "bun test",
    "start": "bun run src/index.js",
    "eval": "bun run src/scripts/run-evals.js"
  }
}
```

`evals/cases/ai-agent-industry-news.json`

```json
{
  "caseId": "case_ai_agent_industry_news",
  "query": "最近 AI Agent 行业资讯和产品发布有哪些值得关注的动态",
  "mustCover": ["行业资讯", "产品发布"],
  "preferredSources": ["36kr.search", "zhihu.search"],
  "freshnessRequirement": "30d",
  "minEvidenceCount": 2,
  "notes": "验证系统能否同时覆盖资讯与产品发布维度"
}
```

`evals/cases/openai-model-release-watch.json`

```json
{
  "caseId": "case_openai_model_release_watch",
  "query": "OpenAI 最近模型发布、评测和外部讨论有哪些值得跟踪的内容",
  "mustCover": ["模型发布", "评测", "讨论"],
  "preferredSources": ["36kr.search", "weibo.search", "zhihu.search"],
  "freshnessRequirement": "30d",
  "minEvidenceCount": 2,
  "notes": "验证系统能否在同一轮里覆盖发布、评测、讨论三种维度"
}
```

- [ ] **Step 4: 运行 eval runner 测试，确认聚合逻辑已经成立**

Run: `bun test tests/eval-runner.test.js`

Expected: PASS，生成的 summary 和 markdown 与测试断言一致。

## Task 6: 做一次端到端验证并准备演示查询

**Files:**
- Modify: `tests/search-api.test.js`
- Test: `tests/result-validator.test.js`
- Test: `tests/search-workflow.test.js`
- Test: `tests/task-store.test.js`
- Test: `tests/eval-runner.test.js`

- [ ] **Step 1: 跑完整自动化测试，确认没有回归**

Run: `bun test`

Expected: PASS，所有测试通过。

- [ ] **Step 2: 本地启动服务，准备一次真实 API 验证**

Run: `bun run dev`

Expected: Bun 启动成功，控制台无启动异常。

- [ ] **Step 3: 用 curl 创建一个真实搜索任务**

Run:

```bash
curl -sS -X POST http://127.0.0.1:3000/api/search \
  -H 'Content-Type: application/json' \
  -H 'X-Request-Id: req_demo_harness' \
  -d '{"query":"最近 AI Agent 行业资讯和产品发布有哪些值得关注的动态"}'
```

Expected: 返回 `202`，JSON 中包含以下字段：

```json
{
  "taskId": "task_xxx",
  "status": "queued",
  "pollUrl": "/api/search/task_xxx",
  "requestId": "req_demo_harness"
}
```

- [ ] **Step 4: 轮询 detail 接口，确认调度与 artifact 数据都可见**

Run:

```bash
curl -sS http://127.0.0.1:3000/api/search/<taskId>/detail \
  -H 'X-Request-Id: req_demo_harness_detail'
```

Expected: 最终响应中至少包含以下字段：

```json
{
  "resultValidationAttempts": [
    {
      "attempt": 1,
      "decision": "accept"
    }
  ],
  "traceEvents": [
    {
      "node": "planner"
    },
    {
      "node": "evaluator"
    },
    {
      "node": "resultValidator"
    }
  ],
  "artifacts": {
    "traceUrl": "http://127.0.0.1:3000/data/tasks/<taskId>/run/trace.json",
    "reportUrl": "http://127.0.0.1:3000/data/tasks/<taskId>/run/report.md",
    "scoreUrl": "http://127.0.0.1:3000/data/tasks/<taskId>/run/score.json"
  }
}
```

- [ ] **Step 5: 跑一次 benchmark，确认 eval harness 能生成汇总报告**

Run: `bun run eval`

Expected: 控制台打印 summary JSON，并在 `evals/reports/` 下生成一组 `.json` 和 `.md` 报告文件。

## Self-Review Checklist

- [ ] `resultValidator` 的字段名与 plan 中保持一致：`resultValidationAttempts`、`traceEvents`、`artifacts`
- [ ] `workflow.js` 中 `runDetail -> resultValidator -> compileWiki|planner|failTask` 路由没有拼写不一致
- [ ] `task-store.js` 对新字段做了默认值归一化，避免旧任务记录读取时报错
- [ ] `bun test`、`bun run dev`、`curl`、`bun run eval` 都在计划中给出了明确命令和预期结果

