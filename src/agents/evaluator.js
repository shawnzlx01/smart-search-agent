import { z } from 'zod'
import { createChatOpenAI } from '../lib/openai.js'
import { loadGptModelEnv } from '../lib/env.js'
import { withTimeout } from '../lib/promise-timeout.js'
import { isJsonModeOutputParseError, parseJsonModeOutput } from '../lib/json-mode-output.js'

const retryTargetSchema = z.object({
  type: z.string(),
  aspectId: z.string().nullable().optional(),
  reason: z.string().nullable().optional().default(''),
  advice: z.array(z.string()).optional().default([]),
})

const aspectEvaluationSchema = z.object({
  aspectId: z.string(),
  keywordStatus: z.string().nullable().optional().default('unknown'),
  sourceStatus: z.string().nullable().optional().default('unknown'),
  bindingStatus: z.string().nullable().optional().default('unknown'),
})

const evaluationSchema = z.object({
  isMatch: z.boolean().nullable().optional(),
  decision: z.enum(['accept', 'revise', 'reject']).nullable().optional(),
  score: z.number().min(0).max(1),
  problems: z.array(z.string()).optional().default([]),
  blockingProblems: z.array(z.string()).optional().default([]),
  warnings: z.array(z.string()).optional().default([]),
  keywordAdvice: z.array(z.string()).optional().default([]),
  sourceAdvice: z.array(z.string()).optional().default([]),
  retryTargets: z.array(retryTargetSchema).optional().default([]),
  aspectEvaluations: z.array(aspectEvaluationSchema).optional().default([]),
  retryReason: z.string().nullable().optional().default(''),
})

const retryTargetStructuredOutputSchema = z.object({
  type: z.string(),
  aspectId: z.string().nullable(),
  reason: z.string().nullable(),
  advice: z.array(z.string()),
})

const aspectEvaluationStructuredOutputSchema = z.object({
  aspectId: z.string(),
  keywordStatus: z.string().nullable(),
  sourceStatus: z.string().nullable(),
  bindingStatus: z.string().nullable(),
})

const evaluationStructuredOutputSchema = z.object({
  isMatch: z.boolean().nullable(),
  decision: z.enum(['accept', 'revise', 'reject']).nullable(),
  score: z.number().min(0).max(1),
  problems: z.array(z.string()),
  blockingProblems: z.array(z.string()),
  warnings: z.array(z.string()),
  keywordAdvice: z.array(z.string()),
  sourceAdvice: z.array(z.string()),
  retryTargets: z.array(retryTargetStructuredOutputSchema),
  aspectEvaluations: z.array(aspectEvaluationStructuredOutputSchema),
  retryReason: z.string(),
})

function normalizeEvaluation(response) {
  const parsedEvaluation = evaluationSchema.parse(response)
  const decision =
    parsedEvaluation.decision ||
    (parsedEvaluation.isMatch === true ? 'accept' : parsedEvaluation.score >= 0.6 ? 'revise' : 'reject')
  const isMatch = parsedEvaluation.isMatch ?? decision === 'accept'

  return {
    ...parsedEvaluation,
    isMatch,
    decision,
    retryReason: parsedEvaluation.retryReason?.trim() || '',
    retryTargets: parsedEvaluation.retryTargets.map((target) => ({
      ...target,
      aspectId: target.aspectId?.trim() || undefined,
      reason: target.reason?.trim() || '',
      advice: target.advice.map((entry) => entry.trim()).filter(Boolean),
    })),
    aspectEvaluations: parsedEvaluation.aspectEvaluations.map((aspectEvaluation) => ({
      ...aspectEvaluation,
      keywordStatus: aspectEvaluation.keywordStatus?.trim() || 'unknown',
      sourceStatus: aspectEvaluation.sourceStatus?.trim() || 'unknown',
      bindingStatus: aspectEvaluation.bindingStatus?.trim() || 'unknown',
    })),
  }
}

function createEvaluatorError(code, message, cause) {
  const error = new Error(message)
  error.code = code

  if (cause) {
    error.cause = cause
  }

  return error
}

function buildEvaluatorPrompt({ query, plan, sourceCatalog }) {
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
      content: `你是搜索计划评估 agent。你的任务是只评估输入 JSON 里的 query 和 plan 是否匹配，不要进行网页搜索，不要调用外部知识，不要补写新的完整计划。

评估维度:
1. 意图匹配: focusTopic 是否抓住 query 的核心对象，不能是过宽泛或偏题的泛词。
2. 关键词质量: keywords 是否是可直接搜索的短语，是否覆盖 query 明确要求的维度，是否避免把原始整句直接塞回。
3. 来源计划: sourcePlans 是否围绕 query 选择合适来源，keywords 与 sourceKey 是否一致，discoveryLimit 是否合理。
4. 可执行性: plan 是否足够具体，能够驱动后续搜索，而不是空泛描述。

判定规则:
- isMatch=true: plan 基本覆盖 query 的核心意图，且没有会明显导致搜索偏题的问题。
- decision=accept: 核心维度已覆盖，可以直接执行。
- decision=revise: 有关键词、来源或绑定可优化项，但 plan 仍基本可执行；这类问题应放入 warnings 或 retryTargets。
- decision=reject: focusTopic 偏题、缺核心维度、没有可执行 sourcePlans，或 sourcePlans 与 query 明显冲突。
- 评估必须基于输入 JSON 里的 availableSources，这代表系统当前真实可执行的数据源。
- 如果 availableSources 中存在明显更合适的来源，plan 却使用弱相关来源承接该维度，应优先给 source 类型 retryTargets；只有导致核心维度不可执行时才 reject。
- 如果某个维度没有理想来源，但 plan 已用 availableSources 中最接近的来源和明确关键词做 best-effort 覆盖，不能因为没有理想来源就阻断爬取，应判为可执行或小问题。
- isMatch=false: focusTopic 偏题、关键词过宽/过窄/遗漏关键维度、没有可执行 sourcePlans、忽略已有更合适来源，或计划不可执行。
- score 取 0 到 1。0.85-1 表示可直接执行，0.6-0.84 表示有小问题但大体可用，低于 0.6 表示需要重写。

阻断与非阻断边界:
- 不要因为“还有更好来源/关键词可以补充”就 reject；核心维度已覆盖且 sourcePlans 可执行时，应 accept 或 revise。
- 缺少用户明确要求的维度是 blockingProblems，例如问“产品、文章、讨论”却没有讨论维度。
- sourceKey 非最优但能抓到相关内容是 warning；sourceKey 与维度明显冲突才是 blockingProblems。
- 关键词模板化但仍包含核心实体和维度词时是 revise；关键词偏题、只有散词、或遗漏核心实体才 reject。
- retryTargets 必须精准指向要局部重跑的部分：keyword 问题用 type=keyword，source 问题用 type=source，绑定/组装问题用 type=assembler，意图/focus/aspect 缺失用 type=intent。

输出要求:
- 只输出结构化评估结果，不要 Markdown，不要解释过程。
- 必须输出 isMatch、decision、score、problems、blockingProblems、warnings、keywordAdvice、sourceAdvice、retryTargets、aspectEvaluations、retryReason。
- retryTargets.type 使用 intent、keyword、source、assembler 中的一种，用来指示局部重跑目标。
- retryTargets.aspectId、retryTargets.reason、aspectEvaluations.*Status 不适用时输出 null。
- problems、blockingProblems、keywordAdvice、sourceAdvice、warnings 每项最多 3 条，每条简短明确。
- decision=accept 时 isMatch=true，problems、blockingProblems、keywordAdvice、sourceAdvice、warnings、retryTargets、aspectEvaluations 使用空数组，retryReason 使用空字符串。
- decision=revise 或 reject 时 isMatch=false，retryReason 必须用一句话说明为什么需要局部重试或为什么被阻断。`,
    },
    {
      role: 'user',
      content: JSON.stringify(
        {
          query,
          plan,
          availableSources,
        },
        null,
        2
      ),
    },
  ]
}

export function createEvaluatorAgent({
  sourceCatalog,
  model = createChatOpenAI(),
  timeoutMs = loadGptModelEnv().timeoutMs,
  debugLogs = false,
} = {}) {
  async function evaluate({ query, plan, attempt = null, taskId = null, requestId = null }) {
    if (!model) {
      throw createEvaluatorError(
        'EVALUATOR_MODEL_REQUIRED',
        'Evaluator requires an LLM model configuration'
      )
    }

    const prompt = buildEvaluatorPrompt({ query, plan, sourceCatalog })

    try {
      const runnable = model.withStructuredOutput(evaluationStructuredOutputSchema, {
        method: 'jsonMode',
        includeRaw: true,
      })
      const rawResponse = await withTimeout(() => runnable.invoke(prompt), {
        timeoutMs,
        onTimeout: () =>
          createEvaluatorError(
            'EVALUATOR_TIMEOUT',
            `Evaluator invocation timed out after ${timeoutMs}ms`
          ),
      })
      const response = parseJsonModeOutput(rawResponse, evaluationSchema)

      return normalizeEvaluation(response)
    } catch (error) {
      let nextError = error

      if (error instanceof z.ZodError || isJsonModeOutputParseError(error)) {
        nextError = createEvaluatorError('EVALUATOR_RESPONSE_INVALID', error.message, error)
      } else if (error?.code !== 'EVALUATOR_TIMEOUT') {
        nextError = createEvaluatorError(
          'EVALUATOR_INVOCATION_FAILED',
          error?.message ?? 'Evaluator invocation failed',
          error
        )
      }

      throw nextError
    }
  }

  return {
    evaluate,
  }
}
