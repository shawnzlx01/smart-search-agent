import { z } from 'zod'
import { createChatOpenAI } from '../lib/openai.js'
import { loadGptModelEnv } from '../lib/env.js'
import { withTimeout } from '../lib/promise-timeout.js'

const searchPlanSchema = z.object({
  focusTopic: z.string().min(1),
  keywords: z.array(z.string()).min(1),
  sourcePlans: z
    .array(
      z.object({
        sourceKey: z.string(),
        keywords: z.array(z.string()).min(1),
        discoveryLimit: z.number().int().min(1).max(50),
      })
    )
    .min(1),
})

function createPlannerError(code, message, cause) {
  const error = new Error(message)
  error.code = code

  if (cause) {
    error.cause = cause
  }

  return error
}

function normalizePlan(response, sourceCatalog) {
  const parsedPlan = searchPlanSchema.parse(response)
  const allowedSourceKeys = new Set(
    sourceCatalog.listDiscoverySources().map((source) => source.sourceKey)
  )
  const sourcePlans = parsedPlan.sourcePlans.filter((sourcePlan) =>
    allowedSourceKeys.has(sourcePlan.sourceKey)
  )

  if (sourcePlans.length === 0) {
    throw createPlannerError(
      'PLANNER_SOURCE_PLAN_INVALID',
      'Planner returned no valid source plans'
    )
  }

  return {
    ...parsedPlan,
    sourcePlans,
    keywords: parsedPlan.keywords.map((keyword) => keyword.trim()).filter(Boolean),
    focusTopic: parsedPlan.focusTopic.trim(),
  }
}

function buildPlannerRequirements() {
  return [
    '返回 focusTopic、keywords、sourcePlans 三个字段',
    'focusTopic 必须是 query 里的核心陈述对象，不要返回泛词',
    'keywords 必须是适合直接搜索的短语，不能拆成单个散词',
    'keywords 数量按用户明确提出的维度生成，不要额外扩写',
    '不要把原始整句 query 直接当成关键词',
    'sourceKey 必须来自 availableSources',
    'sourcePlans 至少返回 1 个',
    'discoveryLimit 取 1-50 的整数',
    '如果 evaluator feedback 指出问题，必须按 feedback 重写计划',
  ]
}

function buildPlannerSystemPrompt() {
  return `你是一个专业的搜索意图分析专家。你的任务是分析用户的自然语言提问，将其转化为适合搜索引擎和信息检索系统的搜索计划。

### 工作流程
1. 理解查询：分析用户想解决的核心问题、技术栈、期望的信息类型，以及最重要的搜索目标。
2. 拆分原始词：先在内部提取用户查询中的原始短语和关键片段，用于理解意图，但不要把这一步的中间结果直接输出。
3. 清洗与扩展：去除无检索意义的虚词，补充必要的同义词、英文对应词和更适合搜索的表达，生成最终 keywords。
4. 识别实体：提取专有名词、框架名、库名、产品名、版本号、公司名等实体，并确定唯一最核心的 focusTopic。
5. 规划检索：从 availableSources 中选择最合适的信息源，生成可执行的 sourcePlans。

### 规则
- 保留专业名词完整性：不要拆分 "LangGraph"、"React Native"、"RAG"、"Next.js 14" 这类术语。
- 中英文互补：若中文概念有稳定英文术语，可在 keywords 中补充英文表达。
- 去停用词：移除 "如何"、"的"、"在"、"请问" 等无检索意义的虚词。
- 实体优先：focusTopic 必须优先落在最关键的技术实体、产品实体或主题实体上。
- 关键词短语化：keywords 必须是可以直接用于搜索的短语，不要输出单个散词。
- 维度覆盖：keywords 数量按用户明确提出的维度生成，不要随意补充无关维度。
- 禁止整句回填：不要把原始整句 query 直接复制到 keywords 中。
- 来源合法性：sourceKey 必须来自 availableSources。
- 来源匹配：有精确来源时必须优先使用，例如论文优先使用 arxiv.search/cnki.search，视频优先使用 youtube.search。
- best-effort 覆盖：如果某个信息维度没有完美来源，也要用 availableSources 中最接近的来源和明确关键词做尽力检索，不要因为缺少完美来源就放弃某个维度。
- 降级规划：替代来源的 keywords 必须保留原始维度意图，例如论文维度仍使用 arXiv、paper、conference、论文、研究论文等词。
- 反馈优先：如果提供了 feedback，必须优先修正 feedback 指出的问题。

### 输出格式
请严格输出 JSON，不要包含 Markdown 标记或额外解释。最终输出字段只允许包含：
- focusTopic: 核心实体或主主题
- keywords: 清洗、扩展后的高质量检索短语列表
- sourcePlans: 面向具体来源的搜索计划列表，每个元素包含 sourceKey、keywords、discoveryLimit`
}

function buildFeedbackGuidance(feedback) {
  if (!feedback) {
    return null
  }

  const sections = ['必须优先解决以下评估问题：']

  if (Array.isArray(feedback.problems) && feedback.problems.length > 0) {
    sections.push(`- 评估问题: ${feedback.problems.join('；')}`)
  }

  if (Array.isArray(feedback.keywordAdvice) && feedback.keywordAdvice.length > 0) {
    sections.push(`- 关键词建议: ${feedback.keywordAdvice.join('；')}`)
  }

  if (Array.isArray(feedback.sourceAdvice) && feedback.sourceAdvice.length > 0) {
    sections.push(`- 来源建议: ${feedback.sourceAdvice.join('；')}`)
  }

  if (feedback.retryReason) {
    sections.push(`- 重试原因: ${feedback.retryReason}`)
  }

  sections.push('请基于以上反馈重写 focusTopic、keywords 和 sourcePlans，不要重复之前被指出的问题。')

  return sections.join('\n')
}

function buildPlannerPrompt({ query, feedback, sourceCatalog, targetItemCount, attempt }) {
  const availableSources = sourceCatalog.listDiscoverySources().map((source) => ({
    sourceKey: source.sourceKey,
    description: source.description,
    contentType: source.contentType,
    supportsDetail: source.supportsDetail,
  }))

  return [
    {
      role: 'system',
      content: buildPlannerSystemPrompt(),
    },
    {
      role: 'user',
      content: JSON.stringify(
        {
          query,
          attempt,
          feedback,
          evaluatorGuidance: buildFeedbackGuidance(feedback),
          targetItemCount,
          availableSources,
          requirements: buildPlannerRequirements(),
        },
        null,
        2
      ),
    },
  ]
}

export function createPlannerAgent({
  sourceCatalog,
  targetItemCount = 100,
  model = createChatOpenAI(),
  timeoutMs = loadGptModelEnv().timeoutMs,
} = {}) {
  async function plan({ query, feedback, attempt }) {
    if (!model) {
      throw createPlannerError(
        'PLANNER_MODEL_REQUIRED',
        'Planner requires an LLM model configuration'
      )
    }

    try {
      const runnable = model.withStructuredOutput(searchPlanSchema)
      const response = await withTimeout(
        () =>
          runnable.invoke(
            buildPlannerPrompt({ query, feedback, sourceCatalog, targetItemCount, attempt })
          ),
        {
          timeoutMs,
          onTimeout: () =>
            createPlannerError('PLANNER_TIMEOUT', `Planner invocation timed out after ${timeoutMs}ms`),
        }
      )
      return normalizePlan(response, sourceCatalog)
    } catch (error) {
      if (error?.code === 'PLANNER_SOURCE_PLAN_INVALID' || error?.code === 'PLANNER_TIMEOUT') {
        throw error
      }

      if (error instanceof z.ZodError) {
        throw createPlannerError('PLANNER_RESPONSE_INVALID', error.message, error)
      }

      throw createPlannerError(
        'PLANNER_INVOCATION_FAILED',
        error?.message ?? 'Planner invocation failed',
        error
      )
    }
  }

  return {
    plan,
  }
}
