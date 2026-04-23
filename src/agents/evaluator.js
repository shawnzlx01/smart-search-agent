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

function buildEvaluatorPrompt({ query, plan }) {
  return [
    {
      role: 'system',
      content:
        '你是搜索评估 agent。判断 plan 是否匹配 query，只输出结构化评估结果。',
    },
    {
      role: 'user',
      content: JSON.stringify(
        {
          query,
          plan,
        },
        null,
        2
      ),
    },
  ]
}

export function createEvaluatorAgent({ sourceCatalog, model = createChatOpenAI(), timeoutMs = loadGptModelEnv().timeoutMs } = {}) {
  async function evaluate({ query, plan }) {
    if (!model) {
      throw createEvaluatorError(
        'EVALUATOR_MODEL_REQUIRED',
        'Evaluator requires an LLM model configuration'
      )
    }

    try {
      const runnable = model.withStructuredOutput(evaluationSchema)
      return evaluationSchema.parse(
        await withTimeout(
          () => runnable.invoke(buildEvaluatorPrompt({ query, plan, sourceCatalog })),
          {
            timeoutMs,
            onTimeout: () =>
              createEvaluatorError(
                'EVALUATOR_TIMEOUT',
                `Evaluator invocation timed out after ${timeoutMs}ms`
              ),
          }
        )
      )
    } catch (error) {
      if (error?.code === 'EVALUATOR_TIMEOUT') {
        throw error
      }

      if (error instanceof z.ZodError) {
        throw createEvaluatorError('EVALUATOR_RESPONSE_INVALID', error.message, error)
      }

      throw createEvaluatorError(
        'EVALUATOR_INVOCATION_FAILED',
        error?.message ?? 'Evaluator invocation failed',
        error
      )
    }
  }

  return {
    evaluate,
  }
}
