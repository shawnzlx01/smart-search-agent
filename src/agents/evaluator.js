import { z } from 'zod'
import { createChatOpenAI } from '../lib/openai.js'
import { loadGptModelEnv } from '../lib/env.js'
import { withTimeout } from '../lib/promise-timeout.js'

const evaluationSchema = z.object({
  isMatch: z.boolean(),
  score: z.number().min(0).max(1),
  problems: z.array(z.string()),
  keywordAdvice: z.array(z.string()),
  sourceAdvice: z.array(z.string()),
  retryReason: z.string(),
})

function createEvaluatorError(code, message, cause) {
  const error = new Error(message)
  error.code = code

  if (cause) {
    error.cause = cause
  }

  return error
}

function logEvaluator(level, entry) {
  const logger = level === 'error' ? console.error : console.log
  logger(JSON.stringify({ level, ...entry }))
}

function logEvaluatorInfo(entry) {
  logEvaluator('info', entry)
}

function logEvaluatorError(entry) {
  logEvaluator('error', entry)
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
- 评估必须基于输入 JSON 里的 availableSources，这代表系统当前真实可执行的数据源。
- 如果 availableSources 中存在明显更合适的来源，plan 却使用弱相关来源承接该维度，应判 isMatch=false 并给出 sourceAdvice。
- 如果某个维度没有理想来源，但 plan 已用 availableSources 中最接近的来源和明确关键词做 best-effort 覆盖，不能因为没有理想来源就阻断爬取，应判为可执行或小问题。
- isMatch=false: focusTopic 偏题、关键词过宽/过窄/遗漏关键维度、没有可执行 sourcePlans、忽略已有更合适来源，或计划不可执行。
- score 取 0 到 1。0.85-1 表示可直接执行，0.6-0.84 表示有小问题但大体可用，低于 0.6 表示需要重写。

输出要求:
- 只输出结构化评估结果，不要 Markdown，不要解释过程。
- problems、keywordAdvice、sourceAdvice 每项最多 3 条，每条简短明确。
- isMatch=true 时 problems、keywordAdvice、sourceAdvice 使用空数组，retryReason 使用空字符串。
- isMatch=false 时 retryReason 必须用一句话说明为什么需要 planner 重试。`,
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

export function createEvaluatorAgent({ sourceCatalog, model = createChatOpenAI(), timeoutMs = loadGptModelEnv().timeoutMs } = {}) {
  async function evaluate({ query, plan, attempt = null, taskId = null, requestId = null }) {
    if (!model) {
      throw createEvaluatorError(
        'EVALUATOR_MODEL_REQUIRED',
        'Evaluator requires an LLM model configuration'
      )
    }

    const prompt = buildEvaluatorPrompt({ query, plan, sourceCatalog })
    const logContext = {
      taskId,
      requestId,
      node: 'evaluator',
      attempt,
    }

    logEvaluatorInfo({
      message: 'evaluator_model_prompt',
      ...logContext,
      prompt,
    })

    try {
      const runnable = model.withStructuredOutput(evaluationSchema)
      const response = await withTimeout(() => runnable.invoke(prompt), {
        timeoutMs,
        onTimeout: () =>
          createEvaluatorError(
            'EVALUATOR_TIMEOUT',
            `Evaluator invocation timed out after ${timeoutMs}ms`
          ),
      })

      logEvaluatorInfo({
        message: 'evaluator_model_response',
        ...logContext,
        response,
      })

      return evaluationSchema.parse(response)
    } catch (error) {
      let nextError = error

      if (error instanceof z.ZodError) {
        nextError = createEvaluatorError('EVALUATOR_RESPONSE_INVALID', error.message, error)
      } else if (error?.code !== 'EVALUATOR_TIMEOUT') {
        nextError = createEvaluatorError(
          'EVALUATOR_INVOCATION_FAILED',
          error?.message ?? 'Evaluator invocation failed',
          error
        )
      }

      logEvaluatorError({
        message: 'evaluator_model_error',
        ...logContext,
        code: nextError?.code ?? null,
        detail: nextError?.message ?? null,
      })

      throw nextError
    }
  }

  return {
    evaluate,
  }
}
