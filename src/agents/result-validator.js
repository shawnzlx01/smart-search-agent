import { z } from 'zod'
import { createChatOpenAI } from '../lib/openai.js'
import { loadGptModelEnv } from '../lib/env.js'
import { withTimeout } from '../lib/promise-timeout.js'
import { evaluateResultValidationRules } from '../lib/result-validation-rules.js'
import { isJsonModeOutputParseError, parseJsonModeOutput } from '../lib/json-mode-output.js'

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

const DEFAULT_MAX_PROMPT_ITEMS = 8
const DEFAULT_MAX_CONTENT_PREVIEW_CHARS = 320
const MAX_VALIDATION_FEEDBACK_ITEMS = 5

function createResultValidatorError(code, message, cause) {
  const error = new Error(message)
  error.code = code

  if (cause) {
    error.cause = cause
  }

  return error
}

function summarizeItemsForPrompt(items, { maxItems, maxContentPreviewChars }) {
  return (Array.isArray(items) ? items : []).slice(0, maxItems).map((item) => ({
    itemId: item.itemId ?? null,
    source: item.source ?? null,
    sourceKey: item.sourceKey ?? null,
    contentType: item.contentType ?? null,
    title: item.title ?? null,
    url: item.url ?? null,
    publishedAt: item.publishedAt ?? null,
    detailStatus: item.detailStatus ?? null,
    snippet: item.snippet ?? null,
    contentPreview: String(item.transcript ?? item.articleContent ?? '').slice(
      0,
      maxContentPreviewChars
    ),
  }))
}

function extractRetryKeywordFromGap(gap) {
  return String(gap ?? '')
    .replace(/\s*缺少有效证据\s*$/u, '')
    .trim()
}

function calculateEvidenceCoverageScore(evidencePackage) {
  const coverageMatrix = Array.isArray(evidencePackage?.coverageMatrix)
    ? evidencePackage.coverageMatrix
    : []

  if (coverageMatrix.length === 0) {
    return null
  }

  const coveredCount = coverageMatrix.filter((entry) => entry?.matchedItemCount > 0).length

  return Number((coveredCount / coverageMatrix.length).toFixed(3))
}

function buildEvidenceRulesValidation({ evidencePackage, rules, attempt }) {
  const knownGaps = Array.isArray(evidencePackage?.knownGaps)
    ? evidencePackage.knownGaps.map((gap) => String(gap ?? '').trim()).filter(Boolean)
    : []

  if (knownGaps.length === 0) {
    return null
  }

  const retryKeywords = knownGaps
    .map(extractRetryKeywordFromGap)
    .filter(Boolean)
    .slice(0, MAX_VALIDATION_FEEDBACK_ITEMS)
  const feedbackGaps = knownGaps.slice(0, MAX_VALIDATION_FEEDBACK_ITEMS)
  const coverageScore = calculateEvidenceCoverageScore(evidencePackage) ?? rules.coverageScore

  return {
    isSatisfied: false,
    satisfactionScore: coverageScore,
    coverageScore,
    missingAspects: feedbackGaps,
    sourceGaps: feedbackGaps,
    retryKeywords,
    retrySourceAdvice: [],
    retryReason: feedbackGaps.join('；'),
    decision: 'retry',
    validatorStage: 'evidence_rules',
    attempt,
    stats: rules.stats,
  }
}

function buildResultValidatorPrompt({
  query,
  plan,
  items,
  sourceCatalog,
  taskId,
  requestId,
  rules,
  maxItems,
  maxContentPreviewChars,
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
      content: `你是抓取结果校验 agent。你只评估当前 items 是否满足用户 query，不要进行新的网页搜索，不要调用外部工具，不要补写完整搜索计划。

评估维度:
1. 需求覆盖: items 是否覆盖 query 明确要求的主题、维度、时间范围和内容类型。
2. 内容完整度: 标题、正文、来源、URL 是否足以支撑后续总结。
3. 来源适配: 当前来源是否适合 query，如果来源不足，给出 sourceGaps 和 retrySourceAdvice。
4. 重试价值: 如果还有明确缺口且可以通过换关键词或来源改善，decision=retry。

判定规则:
- decision=accept: 当前数据足够支撑后续 wiki/report。
- decision=retry: 当前数据缺少明确维度，但可通过 retryKeywords 或 retrySourceAdvice 改善。
- decision=fail: 当前数据不满足要求，且没有清晰可执行的重试方向。
- isSatisfied=true 时 decision 必须是 accept。
- isSatisfied=false 时 retryReason 必须说明为什么不满足。

输出要求:
- 只输出 JSON 对象，不要 Markdown，不要额外解释。
- JSON 必须且只能包含这些字段:
  - isSatisfied: boolean
  - satisfactionScore: number，0 到 1
  - coverageScore: number，0 到 1
  - missingAspects: string[]
  - sourceGaps: string[]
  - retryKeywords: string[]
  - retrySourceAdvice: string[]
  - retryReason: string
  - decision: "accept" | "retry" | "fail"
- missingAspects、sourceGaps、retryKeywords、retrySourceAdvice 每项最多 5 条，短句即可。`,
    },
    {
      role: 'user',
      content: JSON.stringify(
        {
          taskId,
          requestId,
          query,
          plan,
          items: summarizeItemsForPrompt(items, { maxItems, maxContentPreviewChars }),
          itemSelection: {
            totalItemCount: Array.isArray(items) ? items.length : 0,
            includedItemCount: Math.min(Array.isArray(items) ? items.length : 0, maxItems),
            maxContentPreviewChars,
          },
          availableSources,
          deterministicRules: rules,
        },
        null,
        2
      ),
    },
  ]
}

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
- 只输出 JSON 对象，不要 Markdown，不要额外解释。
- JSON 必须且只能包含这些字段:
  - isSatisfied: boolean
  - satisfactionScore: number，0 到 1
  - coverageScore: number，0 到 1
  - missingAspects: string[]
  - sourceGaps: string[]
  - retryKeywords: string[]
  - retrySourceAdvice: string[]
  - retryReason: string
  - decision: "accept" | "retry" | "fail"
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

export function createResultValidatorAgent({
  sourceCatalog,
  model,
  timeoutMs,
  ruleOptions = {},
  maxPromptItems = DEFAULT_MAX_PROMPT_ITEMS,
  maxContentPreviewChars = DEFAULT_MAX_CONTENT_PREVIEW_CHARS,
} = {}) {
  const modelEnv = loadGptModelEnv()
  const resolvedTimeoutMs = timeoutMs ?? modelEnv.resultValidatorTimeoutMs
  const resolvedModel =
    model === undefined
      ? createChatOpenAI({
          ...modelEnv,
          model: modelEnv.resultValidatorModel,
          timeoutMs: resolvedTimeoutMs,
          reasoningEffort: modelEnv.resultValidatorReasoningEffort,
          verbosity: modelEnv.resultValidatorVerbosity,
        })
      : model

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

    const evidenceRulesValidation = buildEvidenceRulesValidation({
      evidencePackage,
      rules,
      attempt,
    })

    if (evidenceRulesValidation) {
      return evidenceRulesValidation
    }

    try {
      const runnable = resolvedModel.withStructuredOutput(resultValidationSchema, {
        method: 'jsonMode',
        includeRaw: true,
      })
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
      const rawResponse = await withTimeout(
        () => runnable.invoke(messages),
        {
          timeoutMs: resolvedTimeoutMs,
          onTimeout: () =>
            createResultValidatorError(
              'RESULT_VALIDATOR_TIMEOUT',
              `Result validator invocation timed out after ${resolvedTimeoutMs}ms`
            ),
        }
      )
      const response = parseJsonModeOutput(rawResponse, resultValidationSchema)

      return {
        ...response,
        validatorStage: evidencePackage ? 'evidence_llm' : 'llm',
        attempt,
        stats: rules.stats,
      }
    } catch (error) {
      if (error?.code === 'RESULT_VALIDATOR_TIMEOUT') {
        throw error
      }

      if (error instanceof z.ZodError || isJsonModeOutputParseError(error)) {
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

  return {
    validate,
  }
}
