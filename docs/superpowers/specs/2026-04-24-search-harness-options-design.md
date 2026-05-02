# 搜索 Harness 方案设计

## 摘要

本文记录了两条可行路径，用于将当前的 `smart-search-agent` 项目演进成一套更容易展示为
“具备 agent 调度可视化、评估证据链和反馈循环”的系统。

两条路径分别是：

- 推荐方案：保留当前 LangGraph 工作流作为 runtime，在其之上补一层 harness 风格的
  run 模型、抓取后校验、评测数据集和可读报告
- 混合方案：使用 Deep Agents 作为顶层 harness，同时保留当前 LangGraph 搜索工作流
  作为专用子工作流

推荐方案更适合作为第一步，因为它可以保留当前控制流，返工更少，并且能直接补上当前最缺的
能力：

- 没有抓取后满意度校验器
- 没有专门的 trace/report 产物层
- 没有 benchmark 风格的 evaluation harness
- 没有一条清晰可讲的 agent 调度与反馈闭环叙事

## 当前状态

项目已经具备一条有意义的 LangGraph 工作流。当前核心流程为：

1. `planner`
2. `evaluator`
3. 如果 plan 被拒绝，则回到 `planner`
4. `buildDiscoveryCommands`
5. `runDiscovery`
6. `buildDetailCommands`
7. `runDetail`
8. `compileWiki`

当前已有的优势：

- 在 [src/agents/workflow.js](/Users/zuolx/work/smart-search-agent/src/agents/workflow.js:1059)
  中已经实现显式图路由和重试逻辑
- 在
  [src/lib/task-store.js](/Users/zuolx/work/smart-search-agent/src/lib/task-store.js:449)
  中已经通过 `nodeHistory`、`activeNode` 和 progress 数据记录节点生命周期
- 在 [src/agents/evaluator.js](/Users/zuolx/work/smart-search-agent/src/agents/evaluator.js:6)
  中已经实现搜索计划的前置评估
- 在
  [tests/search-workflow.test.js](/Users/zuolx/work/smart-search-agent/tests/search-workflow.test.js:1353)
  中已经覆盖重试、超时和完成状态等测试场景

当前相对于完整 harness/eval 叙事的缺口：

- 评估只发生在爬取前，尚未覆盖数据采集完成后的质量检查
- 已经有调度数据，但尚未组织成真正的 trace/report 视图
- 没有一套稳定 benchmark 数据集用于重复跑评测
- 每次 run 还没有形成完整的 artifact bundle，只是保留了任务原始输出
- 缺少一套能清晰说明“为什么重试、重试后质量如何提升”的展示叙事

## 框架定位

当前系统更准确的描述是：`带显式编排的 LangGraph runtime`。

Deep Agents 则是更高一层的 `agent harness`。按照 LangChain 官方术语：

- LangGraph 是偏底层的 runtime，负责精细化编排
- Deep Agents 是更偏意见化的 harness，自带 planning、文件处理、subagent 委派等能力

相关参考：

- https://docs.langchain.com/oss/javascript/concepts/products
- https://docs.langchain.com/oss/javascript/deepagents/overview

这一点很关键，因为迁移到 harness 并不是简单换一个依赖，而是会改变“控制流由谁来决定”。

## 方案 A：推荐方案

### 保留 LangGraph，补 Harness 思维与 Eval 证据链

### 目标

保留当前图结构作为系统编排的唯一事实来源，在其外围增加一层结构化 run harness，使每个任务都
成为一个可复现、可观察、可评分的 run。

该方案把现有 LangGraph 工作流视为执行引擎，然后在上层补齐缺失的 harness 能力。

### 架构

高层流程将演进为：

1. `planner`
2. `evaluator`
3. 如果 plan 不合格则回到 `planner`
4. `buildDiscoveryCommands`
5. `runDiscovery`
6. `buildDetailCommands`
7. `runDetail`
8. `resultValidator`
9. 如果抓取结果不满足用户要求，则回到 `planner`
10. `compileWiki`
11. 写出 run artifacts、trace 和 score summary

关键新增点是 `resultValidator`，它会在抓取完成后对“已采集数据是否满足原始 query”进行评估。

### 需要新增的能力

#### 1. 抓取后校验 agent

在 `runDetail` 和 `compileWiki` 之间增加一个新节点。

输入：

- 用户 query
- 当前 active plan
- 保留下来的 items
- item index
- command errors
- retry count

输出：

- `isSatisfied`
- `satisfactionScore`
- `coverageScore`
- `missingAspects`
- `sourceGaps`
- `retryKeywords`
- `retrySourceAdvice`
- `retryReason`
- `decision`，取值为 `accept`、`retry`、`fail`

路由逻辑：

- `accept` -> `compileWiki`
- `retry` -> 如果重试预算未耗尽，则回到 `planner`
- `fail` -> `failTask`

#### 2. 先规则校验，再调用 LLM 校验

在调用 LLM 校验器之前，先做一层确定性的规则检查，例如：

- 去重后的 item 数量
- 独立来源数量
- 详情正文是否存在
- 时效性是否满足阈值
- 标题和正文是否完整
- 重复率是否过高

这样可以减少不必要的 LLM 调用，也让系统决策逻辑更容易向老板和同事解释。

#### 3. Run Artifact 模型

每个任务都应该输出一组稳定的产物，例如：

- `input.json`
- `plan.json`
- `plan-eval.json`
- `discovery.json`
- `detail.json`
- `result-validation.json`
- `trace.jsonl`
- `score.json`
- `report.md`
- 现有 wiki 相关输出

这样系统就会从“返回 task JSON 的 API”变成“一套会产出可复现 run package 的 harness”。

#### 4. Trace 层

将当前的 `nodeHistory` 升级为更显式的 trace 格式。

每条事件建议至少包含：

- `eventId`
- `taskId`
- `node`
- `attempt`
- `phase`
- `status`
- `startedAt`
- `finishedAt`
- `durationMs`
- `inputSummary`
- `outputSummary`
- `decision`
- `decisionReason`
- `artifactRefs`

这样既能给机器消费，也能直接支持 UI/API 展示。

#### 5. Eval Harness

引入一套稳定 benchmark 数据集，用于重复衡量质量。

建议结构：

- `evals/cases/*.json`
- `evals/reports/*.json`
- `evals/reports/*.md`

每个 case 建议包含：

- `caseId`
- `query`
- `mustCover`
- `preferredSources`
- `freshnessRequirement`
- `minEvidenceCount`
- `notes`

聚合指标建议包括：

- `planPassRate`
- `postCrawlPassRate`
- `firstPassSuccessRate`
- `retrySuccessRate`
- `avgRetryCount`
- `avgLatencyMs`
- `avgCoverageScore`
- `avgSatisfactionScore`
- `emptyDetailRatio`
- `sourceDiversity`

#### 6. 面向演示的报告层

增加一份可直接给人看的报告，清楚说明：

- 用户问了什么
- planner 做了什么规划
- evaluator 为什么通过或拒绝了该 plan
- 实际爬取了哪些来源
- resultValidator 认为还缺什么
- 系统是否进行了重试
- 为什么最终结果被接受

这份报告应该能在不阅读原始 JSON 的情况下独立理解。

### 预期代码改动

可能新增的文件：

- `src/agents/result-validator.js`
- `src/lib/trace-store.js` 或等效 trace 辅助模块
- `src/lib/eval-runner.js`
- `src/lib/run-report.js`
- `evals/cases/*.json`

可能修改的文件：

- `src/agents/workflow.js`
- `src/lib/task-store.js`
- `src/routes/api.js`
- `src/controller/search.js`
- workflow、API detail payload、eval run 的相关测试

### 成本与风险

预估成本：

- 中等
- 风险低于框架迁移
- 能最大程度保留当前图结构和已有测试

主要风险：

- 如果不拆分职责，`workflow.js` 会继续膨胀
- result validation 的 prompt 需要仔细调试
- trace/report 模型如果不是一等公民，后续容易漂移

### 为什么推荐这个方案

- 它直接解决了老板和同事都在关心的质量闭环问题
- 它能在不推翻现有图结构的前提下，建立一套完整 harness/eval 叙事
- 它保留了当前系统最有价值的部分：显式、可控、确定性的路由逻辑
- 它可以最低成本做出前后版本对比的 evaluation 故事

## 方案 B：混合方案

### Deep Agents 作为 Harness，LangGraph 作为专用搜索 Runtime

### 目标

使用 Deep Agents 作为顶层 harness，承接更高层的 planning、delegation 和可选的文件上下文管理；
同时保留当前 LangGraph 搜索工作流，继续作为一个可控的专用运行时。

这不是全量重写，而是一种分层架构。

### 架构

顶层：

- Deep Agents orchestrator

下层专用能力：

- 当前基于 LangGraph 的搜索工作流

一个可能的角色拆分是：

- Deep Agents 顶层 agent 接收用户任务
- 顶层 agent 决定是直接运行搜索、先澄清问题，还是调用专门 subagent
- 当前 LangGraph 工作流被封装成搜索/检索 subagent 或 tool
- 顶层 agent 汇总结果，并选择是否进一步生成最终报告或响应

### 需要新增的能力

#### 1. 顶层 Deep Agents 入口

增加一个新的应用入口，使用 `createDeepAgent()` 管理：

- 顶层 system prompt
- subagent 注册
- 可选的 filesystem-backed artifacts
- 可选的更高层 memory 或 session 机制

#### 2. LangGraph 工作流适配层

将当前搜索工作流包装成以下形式之一：

- 一个 tool
- 一个专用 subagent
- 一个独立任务执行器

这个适配层应该暴露稳定的输入输出契约，而不是把 graph 内部细节泄露给顶层 harness。

#### 3. 共享 Artifact 模型

Deep Agents 层和 LangGraph 层应写入同一套 run artifact 模型，这样演示时不会显得割裂。

#### 4. 共享 Evaluation 流水线

即使采用混合方案，evaluation 仍然应该围绕搜索工作流本身展开，顶层 harness 不能替代
“检索结果是否满足需求”这类领域特定验证逻辑。

### 预期代码改动

可能新增的文件：

- 一个新的 Deep Agents bootstrap 文件
- 一个 LangGraph workflow adapter
- Deep Agents 配置、prompt 和 subagent 定义
- 共享 artifact/report 辅助模块

可能修改的文件：

- service 入口层
- 环境配置层
- 如果外部 API 迁移到新 harness，还需要调整 route/controller 逻辑

### 成本与风险

预估成本：

- 中高
- 复杂度高于方案 A
- 两层编排共存，系统复杂度更高

主要风险：

- Deep Agents 和 LangGraph 之间出现重复编排逻辑
- 如果两层职责边界不清晰，调试会更困难
- 顶层 harness loop 可能引入更高的 token 和 latency 成本
- 测试体系会需要更大范围更新

### 这个方案适合什么场景

只有在满足以下条件之一时才建议采用：

- 领导明确要求展示 Deep Agents 或 batteries-included harness
- 产品方向已经从“搜索流水线”转向更通用的多 agent 助手
- 你希望在顶层尽快引入 subagent、filesystem、memory 等更通用能力

## 两种方案对比

| 维度 | 方案 A：LangGraph + Harness 层 | 方案 B：Deep Agents + LangGraph |
| --- | --- | --- |
| 交付速度 | 更快 | 更慢 |
| 风险 | 更低 | 更高 |
| 对现有 workflow 的复用 | 高 | 中 |
| 演示价值 | 高 | 高 |
| 框架变动幅度 | 低 | 中到高 |
| 调度可视化 | 补完 trace/report 后会很强 | 也可以很强，但会分布在两层 |
| 质量闭环支持 | 直接且清晰 | 仍需在 LangGraph 层单独补 |
| 长期扩展性 | 好 | 如果系统走向更通用平台，会更好 |

## 推荐落地顺序

建议按以下顺序推进：

1. 先实现方案 A
2. 增加 `resultValidator`
3. 增加 trace 和 report artifacts
4. 增加 eval dataset 和 eval runner
5. 通过 API 暴露调度与反馈数据
6. 准备前后版本对比报告，用于演示
7. 只有在领导仍然明确要求 Deep Agents 时，再评估方案 B

这样做的好处是：

- 先把真实质量能力补起来
- 同时保留以后再向更高层 harness 演进的空间

## 演示叙事

无论最终选择哪条路径，演示时都应覆盖以下内容：

1. 原始用户 query
2. planner 输出
3. evaluator 决策
4. 爬取执行时间线
5. resultValidator 决策
6. 如果不满足要求，如何换关键词并重试
7. 最终接受的结果
8. 最终得分与 run report

最有说服力的叙事，不是“我们多加了几个 agent”，而是：

- 系统能解释自己做了什么
- 系统能说明为什么要重试
- 系统能用可重复 evaluation case 证明质量

## 结论

推荐决策：

- 当前阶段先选方案 A
- 将方案 B 视为第二阶段演进路径，而不是第一步实现目标

原因：

- 方案 A 能以最小架构扰动，直接解决当前业务和演示层面的真实缺口
- 方案 B 虽然可行，但只有在产品真的需要一个更高层顶层 harness 时，才值得投入这部分额外复杂度
