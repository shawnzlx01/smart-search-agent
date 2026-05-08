# Planning Agent DeepAgents + 原始流式输出改造计划

> **给执行该计划的 agent/工程师：** 实现时必须使用 `superpowers:subagent-driven-development`（推荐）或 `superpowers:executing-plans`，并按本文的复选框步骤逐项推进。

**目标：** 将抓取前的 `planner` 和 `evaluator` 合并为一个 Deep Agents 驱动的 `planningAgent`，并新增面向 API 调用方的 NDJSON 原始事件流接口。

**架构：** 保留现有 LangGraph 作为确定性搜索 runtime，不重写 discovery/detail/resultValidator/wiki 主链路。将默认的 `planner -> evaluator -> planner` 外层循环收进一个 `planningAgent` 节点，由 Deep Agent supervisor 生成计划、调用 critic subAgent 复核、在内部修正后输出兼容现有 workflow 的 `plan` 和 `evaluation`。新增 HTTP raw stream 端点，复用现有 `taskEvents` 的事件落盘和订阅能力，不另建一套事件系统。

**技术栈：** Bun、Hono、LangGraph、LangChain、Deep Agents `1.9.0`、`@langchain/openai`、Zod、Bun test、NDJSON。

---

## 结论

- **适合**把 `planner + evaluator` 合并为一个 `planningAgent DeepAgent`。
- **不适合**把 `resultValidator` 一起合并进去；它是抓取后的质量闸门，依赖真实 `items` 和 `evidencePackage`，应该留在外层 LangGraph。
- **保留**现有 WebSocket `/api/search/:taskId/events`。
- **新增**原始流接口 `GET /api/search/:taskId/stream`，第一版使用 NDJSON。
- Deep Agents 在 HTTP 服务里只使用默认 state backend，不启用 `FilesystemBackend` 或 `LocalShellBackend`。
- 暂时保留 `src/agents/planner.js` 和 `src/agents/evaluator.js`，作为旧单元测试对象、兼容 fallback 和后续复用来源。

## 文件改动总览

- 新增 `src/agents/planning-agent.js`
  - 封装合并后的规划 agent。
  - 创建 Deep Agent supervisor 和 `plan_critic` subAgent。
  - 将 Deep Agents 的结构化输出转换成当前 workflow 已经使用的 `plan` 和 `evaluation`。

- 修改 `src/agents/workflow.js`
  - 新增 `planningAgentNode`。
  - 默认图结构从 `planner -> evaluator` 改为 `planningAgent`。
  - `resultValidator` 的 retry 路由回到 `planningAgent`。
  - 继续写入 `plannerAttempts` 和 `evaluationAttempts`，避免 API、报告、eval runner 大范围破坏。

- 修改 `src/routes/api.js`
  - 新增 `GET /api/search/:taskId/stream`。
  - 先 replay 历史事件，再订阅实时事件。
  - 每行输出一个 JSON event。

- 修改 `src/lib/agent-transcript.js`
  - 增加 `planningAgent` 的中文展示文案。

- 修改 `public/assets/app.js`
  - 增加 `planningAgent` 的 UI 标签。

- 修改 `src/lib/run-report.js`
  - 报告里显示该次 plan 是否由 `planningAgent` 生成，以及内部复核次数。

- 修改 `package.json` 和 `bun.lock`
  - 新增 `deepagents`。
  - 显式新增 `@langchain/core` 和 `langsmith`，满足 Deep Agents 依赖和 peer dependency。

- 新增 `tests/planning-agent.test.js`
  - 覆盖合并 agent 的结构化输出、错误包装、无模型配置等场景。

- 新增 `tests/search-stream-route.test.js`
  - 覆盖 NDJSON raw stream 的历史 replay、实时事件、`after` 游标。

- 修改相关现有测试
  - `tests/search-workflow.test.js`
  - `tests/search-workflow-events.test.js`
  - `tests/search-api.test.js`
  - `tests/task-store.test.js`
  - `tests/eval-runner.test.js`

## 任务 1：安装依赖

**文件：**
- 修改 `package.json`
- 修改 `bun.lock`

- [ ] **步骤 1：安装 Deep Agents 相关依赖**

执行：

```bash
bun add deepagents @langchain/core langsmith
```

预期：

- `package.json` 出现 `deepagents`、`@langchain/core`、`langsmith`。
- `bun.lock` 被刷新。

- [ ] **步骤 2：确认依赖版本兼容**

执行：

```bash
bun pm ls deepagents @langchain/core langchain @langchain/langgraph langsmith
```

预期：

- `deepagents` 安装成功。
- `langchain` 仍在当前 `1.3.x` 系列。
- `@langchain/langgraph` 仍在兼容的 `1.2.x` 系列。

## 任务 2：新增 NDJSON 原始流接口

**文件：**
- 新增 `tests/search-stream-route.test.js`
- 修改 `src/routes/api.js`

- [ ] **步骤 1：先写历史 replay 测试**

新增测试文件，覆盖：

- 已有事件会从 `taskEvents.listEvents()` 读取。
- `?after=1` 只返回 `sequence > 1` 的事件。
- 响应 `Content-Type` 是 `application/x-ndjson`。

测试核心断言：

```js
expect(response.status).toBe(200)
expect(response.headers.get('content-type')).toContain('application/x-ndjson')
expect(rows).toEqual([
  expect.objectContaining({
    sequence: 2,
    type: 'node.completed',
    taskId: 'task_stream_demo',
    payload: expect.objectContaining({ node: 'planningAgent' }),
  }),
])
```

- [ ] **步骤 2：实现 replay-only 版本**

在 `src/routes/api.js` 增加 NDJSON 编码函数：

```js
function encodeNdjson(value) {
  return `${JSON.stringify(value)}\n`
}
```

增加 stream 构造函数：

```js
function createNdjsonStream({ taskId, taskEvents, afterSequence }) {
  return new ReadableStream({
    async start(controller) {
      const events = typeof taskEvents?.listEvents === 'function'
        ? await taskEvents.listEvents(taskId, { afterSequence })
        : []

      for (const event of events) {
        controller.enqueue(encodeNdjson(event))
      }

      controller.close()
    },
  })
}
```

新增路由：

```js
app.get('/search/:taskId/stream', async (context) => {
  const taskId = context.req.param('taskId')
  const task = await searchService.getTaskDetail(taskId)

  if (!task) {
    const requestId = context.get('requestId') ?? null
    return context.json({ code: 404, message: 'TASK_NOT_FOUND', requestId }, 404)
  }

  const afterSequence = parseEventCursor(context.req.query('after'))

  return new Response(createNdjsonStream({ taskId, taskEvents, afterSequence }), {
    headers: {
      'Content-Type': 'application/x-ndjson; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
    },
  })
})
```

- [ ] **步骤 3：运行流接口测试**

执行：

```bash
bun test tests/search-stream-route.test.js
```

预期：replay 测试通过。

- [ ] **步骤 4：加入实时订阅和 heartbeat**

将 `createNdjsonStream` 扩展为：

```js
function createNdjsonStream({ taskId, taskEvents, afterSequence, signal, heartbeatMs = 15000 }) {
  return new ReadableStream({
    async start(controller) {
      let unsubscribe = null
      let heartbeat = null
      let closed = false

      function close() {
        if (closed) {
          return
        }

        closed = true
        clearInterval(heartbeat)

        if (typeof unsubscribe === 'function') {
          unsubscribe()
        }

        controller.close()
      }

      function enqueue(value) {
        if (!closed) {
          controller.enqueue(encodeNdjson(value))
        }
      }

      const events = typeof taskEvents?.listEvents === 'function'
        ? await taskEvents.listEvents(taskId, { afterSequence })
        : []

      for (const event of events) {
        enqueue(event)
      }

      if (typeof taskEvents?.subscribe === 'function') {
        unsubscribe = taskEvents.subscribe(taskId, enqueue)
      }

      heartbeat = setInterval(() => {
        enqueue({
          type: 'heartbeat',
          taskId,
          createdAt: new Date().toISOString(),
        })
      }, heartbeatMs)

      signal?.addEventListener('abort', close, { once: true })
    },
  })
}
```

路由调用时传入 `context.req.raw.signal`。

- [ ] **步骤 5：补充实时事件测试**

覆盖：

- 打开 `/api/search/:taskId/stream` 后再调用 `taskEvents.publish()`。
- reader 能读到实时发布的事件。
- `reader.cancel()` 后订阅能正常释放。

执行：

```bash
bun test tests/search-stream-route.test.js
```

预期：全部通过。

## 任务 3：定义 `planningAgent` 合同

**文件：**
- 新增 `src/agents/planning-agent.js`
- 新增 `tests/planning-agent.test.js`

- [ ] **步骤 1：先写无模型配置失败测试**

测试：

```js
const planningAgent = createPlanningAgent({
  sourceCatalog: createSourceCatalog(),
  model: null,
})

await expect(
  planningAgent.plan({
    query: 'AI Agent 产品和文章',
    attempt: 1,
  })
).rejects.toMatchObject({
  code: 'PLANNING_AGENT_MODEL_REQUIRED',
})
```

- [ ] **步骤 2：实现最小错误包装**

`src/agents/planning-agent.js` 初始实现：

```js
import { z } from 'zod'
import { createChatOpenAI } from '../lib/openai.js'
import { loadGptModelEnv } from '../lib/env.js'

function createPlanningAgentError(code, message, cause) {
  const error = new Error(message)
  error.code = code

  if (cause) {
    error.cause = cause
  }

  return error
}

export function createPlanningAgent({
  sourceCatalog,
  model = createChatOpenAI(),
  timeoutMs = loadGptModelEnv().timeoutMs,
  createDeepAgentImpl = null,
  maxInternalRevisions = 2,
} = {}) {
  async function plan() {
    if (!model) {
      throw createPlanningAgentError(
        'PLANNING_AGENT_MODEL_REQUIRED',
        'Planning agent requires an LLM model configuration'
      )
    }

    if (!createDeepAgentImpl) {
      throw createPlanningAgentError(
        'PLANNING_AGENT_DEEPAGENT_REQUIRED',
        'Planning agent requires a Deep Agents factory'
      )
    }

    return null
  }

  return {
    plan,
  }
}
```

- [ ] **步骤 3：写结构化输出测试**

用 fake `createDeepAgentImpl` 返回：

```js
{
  structuredResponse: {
    plan: {
      focusTopic: 'AI Agent',
      keywords: ['AI Agent 产品', 'AI Agent 文章'],
      sourcePlans: [
        {
          sourceKey: '36kr.search',
          keywords: ['AI Agent 产品'],
          discoveryLimit: 5,
        },
      ],
    },
    evaluation: {
      isMatch: true,
      decision: 'accept',
      score: 0.91,
      problems: [],
      blockingProblems: [],
      warnings: [],
      keywordAdvice: [],
      sourceAdvice: [],
      retryTargets: [],
      retryReason: '',
    },
    internalAttempts: [
      { stage: 'draft', summary: 'created initial plan' },
      { stage: 'critic', summary: 'accepted plan' },
    ],
  },
}
```

断言 `planningAgent.plan()` 返回：

- `plan.focusTopic === 'AI Agent'`
- `evaluation.decision === 'accept'`
- `evaluation.isMatch === true`
- `internalAttempts` 是数组
- `createDeepAgentImpl` 收到 `responseFormat`

- [ ] **步骤 4：实现 Zod schema 和 Deep Agent 调用**

在 `planning-agent.js` 中定义：

```js
const sourcePlanSchema = z.object({
  sourceKey: z.string().min(1),
  keywords: z.array(z.string()).min(1),
  discoveryLimit: z.number().int().min(1).max(50),
})

const searchPlanSchema = z.object({
  focusTopic: z.string().min(1),
  keywords: z.array(z.string()).min(1),
  sourcePlans: z.array(sourcePlanSchema).min(1),
  intentPlan: z.any().optional(),
})

const evaluationSchema = z.object({
  isMatch: z.boolean().optional(),
  decision: z.enum(['accept', 'revise', 'reject']).optional(),
  score: z.number().min(0).max(1),
  problems: z.array(z.string()).optional().default([]),
  blockingProblems: z.array(z.string()).optional().default([]),
  warnings: z.array(z.string()).optional().default([]),
  keywordAdvice: z.array(z.string()).optional().default([]),
  sourceAdvice: z.array(z.string()).optional().default([]),
  retryTargets: z.array(z.any()).optional().default([]),
  retryReason: z.string().optional().default(''),
})

const planningAgentResponseSchema = z.object({
  plan: searchPlanSchema,
  evaluation: evaluationSchema,
  internalAttempts: z
    .array(
      z.object({
        stage: z.string().min(1),
        summary: z.string().min(1),
      })
    )
    .optional()
    .default([]),
})
```

`plan()` 的最终返回结构必须是：

```js
{
  plan,
  evaluation,
  internalAttempts,
}
```

其中 `evaluation` 要补齐：

```js
const decision = parsed.evaluation.decision ?? (parsed.evaluation.isMatch ? 'accept' : 'reject')

evaluation: {
  ...parsed.evaluation,
  decision,
  isMatch: parsed.evaluation.isMatch ?? decision === 'accept',
}
```

- [ ] **步骤 5：运行 planning agent 测试**

执行：

```bash
bun test tests/planning-agent.test.js
```

预期：全部通过。

## 任务 4：接入 LangGraph workflow

**文件：**
- 修改 `src/agents/workflow.js`
- 修改 `tests/search-workflow.test.js`
- 修改 `tests/search-workflow-events.test.js`

- [ ] **步骤 1：写 workflow 级测试**

新增测试证明：

- workflow 使用 `planningAgent`。
- 任务仍写入 `plannerAttempts`。
- 任务仍写入 `evaluationAttempts`。
- `nodeHistory` 包含 `planningAgent`。

核心断言：

```js
expect(nextTaskRecord.plannerAttempts).toEqual([
  expect.objectContaining({
    attempt: 1,
    planningAgent: true,
    focusTopic: 'AI Agent',
  }),
])

expect(nextTaskRecord.evaluationAttempts).toEqual([
  expect.objectContaining({
    attempt: 1,
    planningAgent: true,
    decision: 'accept',
  }),
])

expect(nextTaskRecord.nodeHistory.map((entry) => entry.node)).toContain('planningAgent')
```

- [ ] **步骤 2：引入新 agent**

在 `src/agents/workflow.js` 增加：

```js
import { createPlanningAgent } from './planning-agent.js'
```

`createWorkflowRunner` 参数增加：

```js
planningAgent = createPlanningAgent({ sourceCatalog }),
```

暂时保留：

```js
planner = createPlannerAgent({ sourceCatalog }),
evaluator = createEvaluatorAgent({ sourceCatalog, debugLogs }),
```

- [ ] **步骤 3：新增 `planningAgentNode`**

节点职责：

- 调用 `planningAgent.plan()`。
- 得到 `{ plan, evaluation, internalAttempts }`。
- 复用现有 `shouldProceedAfterPlanEvaluation()`。
- 计算 `retryCount`。
- 写入 `plannerAttempts`、`evaluationAttempts`、`activePlan`、`errors`。
- 返回后续路由所需 state。

必须写入兼容数据：

```js
const nextPlannerAttempts = [
  ...state.plannerAttempts,
  {
    attempt,
    ...plan,
    planningAgent: true,
    internalAttempts: Array.isArray(result.internalAttempts) ? result.internalAttempts : [],
  },
]

const nextEvaluationAttempts = [
  ...state.evaluationAttempts,
  {
    attempt,
    ...normalizedEvaluation,
    planningAgent: true,
  },
]
```

- [ ] **步骤 4：替换图结构**

新图结构：

```text
START
  -> planningAgent
  -> buildDiscoveryCommands
  -> runDiscovery
  -> buildDetailCommands
  -> runDetail
  -> resultValidator
  -> compileWiki | planningAgent | failTask
```

`routeAfterEvaluation()` 中 retry 返回：

```js
return 'planningAgent'
```

`routeAfterResultValidation()` 中 retry 返回：

```js
return 'planningAgent'
```

- [ ] **步骤 5：运行 workflow 测试**

执行：

```bash
bun test tests/search-workflow.test.js
```

预期：

- 新的 `planningAgent` 测试通过。
- 旧的精确 node order 测试可能失败，下一任务统一改。

## 任务 5：更新 UI、转录文案、报告和测试预期

**文件：**
- 修改 `public/assets/app.js`
- 修改 `src/lib/agent-transcript.js`
- 修改 `src/lib/run-report.js`
- 修改相关测试

- [ ] **步骤 1：更新 UI 标签**

在 `public/assets/app.js` 的 `NODE_LABELS` 增加：

```js
planningAgent: '制定并复核搜索计划',
```

保留旧的 `planner`、`evaluator`，用于历史任务展示。

- [ ] **步骤 2：更新 transcript 文案**

在 `src/lib/agent-transcript.js` 中给 `planningAgent` 增加 label：

```js
planningAgent: '制定并复核搜索计划',
```

开始阶段文案：

```js
if (payload.node === 'planningAgent') {
  return '我先拆解你的问题，生成搜索计划，并在抓取前复核这个计划是否足够可执行。'
}
```

完成阶段文案：

```js
if (payload.node === 'planningAgent') {
  const keywords = Array.isArray(summary.keywords) ? summary.keywords.slice(0, 3).join('、') : ''
  const decision = summary.decision ? `复核结论是 ${summary.decision}` : '复核已完成'

  return `搜索计划已经完成，重点是「${summary.focusTopic || '当前问题'}」。${decision}，我会围绕 ${keywords || '核心关键词'} 推进后续检索。`
}
```

- [ ] **步骤 3：更新 run report**

在 `src/lib/run-report.js` 的规划结果段落增加：

```js
`- planningAgent: ${latestPlan?.planningAgent ? 'yes' : 'no'}`,
`- internalAttempts: ${Array.isArray(latestPlan?.internalAttempts) ? latestPlan.internalAttempts.length : 0}`,
```

- [ ] **步骤 4：更新精确 node order 测试**

将旧顺序：

```js
[
  'planner',
  'evaluator',
  'planner',
  'evaluator',
  'buildDiscoveryCommands',
  'runDiscovery',
  'buildDetailCommands',
  'runDetail',
  'resultValidator',
  'compileWiki',
]
```

改为：

```js
[
  'planningAgent',
  'planningAgent',
  'buildDiscoveryCommands',
  'runDiscovery',
  'buildDetailCommands',
  'runDetail',
  'resultValidator',
  'compileWiki',
]
```

只关心覆盖面的测试，使用：

```js
expect(nextTaskRecord.nodeHistory.map((entry) => entry.node)).toEqual(
  expect.arrayContaining(['planningAgent', 'resultValidator'])
)
```

- [ ] **步骤 5：保持 API 兼容测试**

继续断言：

```js
expect(Array.isArray(body.plannerAttempts)).toBe(true)
expect(Array.isArray(body.evaluationAttempts)).toBe(true)
expect(Array.isArray(body.resultValidationAttempts)).toBe(true)
```

新增断言：

```js
expect(body.plannerAttempts.at(-1)).toEqual(
  expect.objectContaining({ planningAgent: true })
)
expect(body.evaluationAttempts.at(-1)).toEqual(
  expect.objectContaining({ planningAgent: true })
)
```

- [ ] **步骤 6：运行受影响测试**

执行：

```bash
bun test tests/search-workflow.test.js tests/search-workflow-events.test.js tests/search-api.test.js tests/task-store.test.js tests/eval-runner.test.js
```

预期：全部通过。

## 任务 6：保留 fallback 和旧单元测试

**文件：**
- 修改 `src/agents/workflow.js`
- 保留 `tests/planner.test.js`
- 保留 `tests/evaluator.test.js`

- [ ] **步骤 1：不要删除旧模块**

保留：

```text
src/agents/planner.js
src/agents/evaluator.js
tests/planner.test.js
tests/evaluator.test.js
```

原因：

- 旧模块仍可作为兼容 fallback。
- 旧测试能继续约束 prompt、schema 和确定性 routing 的行为。
- 后续如果发现 Deep Agent 规划不稳定，可以快速回退。

- [ ] **步骤 2：增加 legacy planning agent adapter**

在 `workflow.js` 中增加：

```js
function createLegacyPlanningAgent({ planner, evaluator }) {
  return {
    async plan({ query, feedback, previousPlan, attempt, taskId, requestId }) {
      const plan = await planner.plan({ query, feedback, previousPlan, attempt })
      const evaluation = await evaluator.evaluate({ query, plan, attempt, taskId, requestId })

      return {
        plan,
        evaluation,
        internalAttempts: [
          { stage: 'planner', summary: 'legacy planner generated plan' },
          { stage: 'evaluator', summary: 'legacy evaluator reviewed plan' },
        ],
      }
    },
  }
}
```

在 `createWorkflowRunner` 中解析：

```js
const resolvedPlanningAgent =
  planningAgent ?? createLegacyPlanningAgent({ planner, evaluator })
```

`planningAgentNode` 内部只使用 `resolvedPlanningAgent`。

- [ ] **步骤 3：运行旧测试**

执行：

```bash
bun test tests/planner.test.js tests/evaluator.test.js
```

预期：全部通过。

## 任务 7：完整验证

**文件：**
- 无新增文件。

- [ ] **步骤 1：跑完整测试**

执行：

```bash
bun test
```

预期：全部通过。

- [ ] **步骤 2：启动服务做手工验证**

执行：

```bash
bun run dev
```

另开终端创建任务：

```bash
curl -sS -X POST http://127.0.0.1:3000/api/search \
  -H 'Content-Type: application/json' \
  -d '{"query":"AI Agent 最近有哪些产品和文章值得关注"}'
```

预期：返回 `taskId`、`status`、`pollUrl`。

- [ ] **步骤 3：验证 NDJSON 原始流**

执行：

```bash
curl -N http://127.0.0.1:3000/api/search/<taskId>/stream
```

预期输出包含类似事件：

```json
{"type":"node.started","payload":{"node":"planningAgent"}}
{"type":"node.completed","payload":{"node":"planningAgent"}}
{"type":"tool.call.started"}
{"type":"tool.output.delta"}
{"type":"node.started","payload":{"node":"resultValidator"}}
{"type":"task.completed"}
```

- [ ] **步骤 4：验证断线续传**

执行：

```bash
curl -N "http://127.0.0.1:3000/api/search/<taskId>/stream?after=1"
```

预期：第一条持久化事件的 `sequence` 大于 `1`。

## 验收标准

- 新任务的第一个 workflow 节点是 `planningAgent`。
- 新任务不再默认经过独立的 `planner` 和 `evaluator` 节点。
- 任务详情仍然暴露 `plannerAttempts`、`evaluationAttempts`、`resultValidationAttempts`。
- 新任务里 `plannerAttempts.at(-1).planningAgent === true`。
- 新任务里 `evaluationAttempts.at(-1).planningAgent === true`。
- `resultValidator` 仍然是独立的 post-crawl 节点。
- `GET /api/search/:taskId/stream` 能输出合法 NDJSON。
- NDJSON stream 支持历史 replay、实时事件、`after` 续传。
- 原 WebSocket `/api/search/:taskId/events` 行为不变。
- `bun test` 通过。

## 实现注意事项

- 不要把 Deep Agents 内部思考过程当成用户最终回答直接暴露。
- 结构化规划 JSON 可以作为机器事件存在，但面向用户的 assistant 文案应继续由 transcript 层控制。
- 如果 Deep Agents 产生 summarization token，要根据 metadata 过滤，不转发为公开 `assistant.message.delta`。
- retry budget 语义必须保持当前行为：可用但降级的 plan 可以带 warning 继续执行。
- 不要给 HTTP 服务里的 Deep Agent 增加 shell 执行能力。
- 如果当前 checkout 没有 `.git` 元数据，跳过 commit 步骤，在最终说明里记录测试和手工验证结果。
