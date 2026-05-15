import { z } from 'zod'
import { createChatOpenAI } from '../lib/openai.js'
import { loadGptModelEnv } from '../lib/env.js'
import { withTimeout } from '../lib/promise-timeout.js'
import { routeSourcesForIntentPlan } from '../lib/source-router.js'
import { assembleSearchPlan } from '../lib/plan-assembler.js'
import { isJsonModeOutputParseError, parseJsonModeOutput } from '../lib/json-mode-output.js'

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

const intentPlanAspectSchema = z.object({
  id: z.string().min(1),
  label: z.string().nullable().optional(),
  contentTypes: z.array(z.string()).min(1),
  freshness: z.string().nullable().optional(),
  keywords: z.array(z.string()).min(1),
})

const intentPlanSchema = z.object({
  focusTopic: z.string().min(1),
  languages: z.array(z.string()).nullable().optional().default([]),
  aspects: z.array(intentPlanAspectSchema).min(1),
})

const intentPlanStructuredOutputSchema = z.object({
  focusTopic: z.string().min(1),
  languages: z.array(z.string()).nullable(),
  aspects: z
    .array(
      z.object({
        id: z.string().min(1),
        label: z.string().nullable(),
        contentTypes: z.array(z.string()).min(1),
        freshness: z.string().nullable(),
        keywords: z.array(z.string()).min(1),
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

function normalizeLegacyPlan(response, sourceCatalog) {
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

function normalizeIntentPlan(response) {
  const parsedPlan = intentPlanSchema.parse(response)

  return {
    ...parsedPlan,
    focusTopic: parsedPlan.focusTopic.trim(),
    languages: (parsedPlan.languages ?? []).map((language) => language.trim()).filter(Boolean),
    aspects: parsedPlan.aspects.map((aspect) => {
      const id = aspect.id.trim()

      return {
        ...aspect,
        id,
        label: aspect.label?.trim() || id,
        freshness: aspect.freshness?.trim() || undefined,
        contentTypes: aspect.contentTypes.map((contentType) => contentType.trim()).filter(Boolean),
        keywords: aspect.keywords.map((keyword) => keyword.trim()).filter(Boolean),
      }
    }),
  }
}

function normalizePlan(response, sourceCatalog, feedback = null) {
  if (Array.isArray(response?.sourcePlans)) {
    return normalizeLegacyPlan(response, sourceCatalog)
  }

  const intentPlan = normalizeIntentPlan(response)
  const sourceRoutes = routeSourcesForIntentPlan({ intentPlan, sourceCatalog, feedback })
  const plan = assembleSearchPlan({ intentPlan, sourceRoutes })

  if (plan.sourcePlans.length === 0) {
    throw createPlannerError(
      'PLANNER_SOURCE_PLAN_INVALID',
      'Planner returned no valid source plans'
    )
  }

  return plan
}

function hasOnlySourceRetryTargets(feedback) {
  const retryTargets = Array.isArray(feedback?.retryTargets) ? feedback.retryTargets : []

  return retryTargets.length > 0 && retryTargets.every((target) => target?.type === 'source')
}

function canRerouteSourcesOnly({ feedback, previousPlan }) {
  return Boolean(previousPlan?.intentPlan) && hasOnlySourceRetryTargets(feedback)
}

function reroutePreviousIntentPlan({ previousPlan, sourceCatalog, feedback }) {
  const sourceRoutes = routeSourcesForIntentPlan({
    intentPlan: previousPlan.intentPlan,
    sourceCatalog,
    feedback,
  })
  const plan = assembleSearchPlan({
    intentPlan: previousPlan.intentPlan,
    sourceRoutes,
  })

  if (plan.sourcePlans.length === 0) {
    throw createPlannerError(
      'PLANNER_SOURCE_PLAN_INVALID',
      'Planner returned no valid source plans'
    )
  }

  return plan
}

function buildPlannerRequirements() {
  return [
    '返回 focusTopic、languages、aspects 三个字段',
    'focusTopic 必须是 query 里的核心陈述对象，不要返回泛词',
    'aspects 必须按用户明确提出的信息维度拆分，例如产品、文章、讨论、论文、视频',
    '每个 aspect 必须包含 id、label、contentTypes、keywords',
    'keywords 必须是适合直接搜索的短语，不能拆成单个散词',
    '不要把原始整句 query 直接当成关键词',
    'contentTypes 必须使用 product、article、discussion、post、trend、paper、video、webpage 中最接近的类型',
    '不要输出 sourcePlans，信息源由系统根据 aspects 规则选择',
    '如果 evaluator feedback 指出关键词或意图问题，必须按 feedback 重写对应 aspect',
  ]
}

function buildPlannerSystemPrompt() {
  return `你是一个专业的搜索意图分析专家。你的任务是分析用户的自然语言提问，将其转化为适合搜索引擎和信息检索系统的意图与关键词计划。

### 工作流程
1. 理解查询：分析用户想解决的核心问题、技术栈、期望的信息类型，以及最重要的搜索目标。
2. 拆分原始词：先在内部提取用户查询中的原始短语和关键片段，用于理解意图，但不要把这一步的中间结果直接输出。
3. 清洗与扩展：去除无检索意义的虚词，补充必要的同义词、英文对应词和更适合搜索的表达，生成最终 keywords。
4. 识别实体：提取专有名词、框架名、库名、产品名、版本号、公司名等实体，并确定唯一最核心的 focusTopic。
5. 维度建模：将用户明确要求的信息类型拆成 aspects，例如产品、文章、讨论、论文、视频、趋势等。

### 规则
- 保留专业名词完整性：不要拆分 "LangGraph"、"React Native"、"RAG"、"Next.js 14" 这类术语。
- 中英文互补：若中文概念有稳定英文术语，可在 keywords 中补充英文表达。
- 去停用词：移除 "如何"、"的"、"在"、"请问" 等无检索意义的虚词。
- 实体优先：focusTopic 必须优先落在最关键的技术实体、产品实体或主题实体上。
- 关键词短语化：keywords 必须是可以直接用于搜索的短语，不要输出单个散词。
- 维度覆盖：keywords 数量按用户明确提出的维度生成，不要随意补充无关维度。
- 禁止整句回填：不要把原始整句 query 直接复制到 keywords 中。
- aspect 完整性：用户明确问到的每个维度都必须有独立 aspect；不要把“产品、文章、讨论”混成一个 aspect。
- contentTypes 精确性：产品用 product；新闻、博客、newsletter、深度文章用 article；社区讨论用 discussion；社媒帖子用 post；趋势热度用 trend；论文用 paper；视频用 video。
- keywords 质量：每个 aspect 输出 2-5 个短语，必须包含核心实体 + 维度词；近期/热门类 query 要包含 latest、recent、trending、top、hot 或中文“最近/热门/最新”等限定词。
- 双语覆盖：中文 query 涉及国际技术/产品生态时，优先同时给中文和英文关键词；中文本土平台维度保留中文关键词。
- 来源合法性：不要输出 sourceKey；系统会基于 availableSources 进行 deterministic source routing。
- 来源匹配：contentTypes 必须能让系统选择合适来源，例如论文使用 paper、视频使用 video、产品使用 product。
- best-effort 覆盖：如果某个信息维度没有完美来源，也要保留该 aspect 和明确关键词，不要因为缺少完美来源就放弃某个维度。
- 降级规划：替代来源由系统处理，但 keywords 必须保留原始维度意图，例如论文维度仍使用 arXiv、paper、conference、论文、研究论文等词。
- 反馈优先：如果提供了 feedback，必须优先修正 feedback 指出的问题。

### 质量门槛
- 输出必须能让评估器一次性判断为 accept：核心对象正确、所有显式维度覆盖、关键词可直接搜索。
- 不要输出空泛词，如 "AI"、"agent"、"article"；必须输出组合短语，如 "AI agent trending products"。
- 不要为了覆盖面随意添加用户没问的维度；可以添加同义表达，但不能改变搜索目标。

### 输出格式
请严格输出 JSON，不要包含 Markdown 标记或额外解释。最终输出字段只允许包含：
- focusTopic: 核心实体或主主题
- languages: 查询应覆盖的语言，例如 ["zh","en"]
- aspects: 明确维度列表，每个元素包含 id、label、contentTypes、freshness、keywords`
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

  sections.push('请基于以上反馈重写 focusTopic 和 aspects.keywords，不要重复之前被指出的问题。')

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
  targetItemCount = 80,
  model = createChatOpenAI(),
  timeoutMs = loadGptModelEnv().timeoutMs,
} = {}) {
  async function plan({ query, feedback, previousPlan = null, attempt }) {
    if (canRerouteSourcesOnly({ feedback, previousPlan })) {
      return reroutePreviousIntentPlan({ previousPlan, sourceCatalog, feedback })
    }

    if (!model) {
      throw createPlannerError(
        'PLANNER_MODEL_REQUIRED',
        'Planner requires an LLM model configuration'
      )
    }

    try {
      const runnable = model.withStructuredOutput(intentPlanStructuredOutputSchema, {
        method: 'jsonMode',
        includeRaw: true,
      })
      const rawResponse = await withTimeout(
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
      const response = parseJsonModeOutput(rawResponse)
      return normalizePlan(response, sourceCatalog, feedback)
    } catch (error) {
      if (error?.code === 'PLANNER_SOURCE_PLAN_INVALID' || error?.code === 'PLANNER_TIMEOUT') {
        throw error
      }

      if (error instanceof z.ZodError || isJsonModeOutputParseError(error)) {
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
