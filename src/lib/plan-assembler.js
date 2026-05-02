function unique(values) {
  return [...new Set(values.map((value) => String(value ?? '').trim()).filter(Boolean))]
}

function collectAspectKeywords(intentPlan, aspectRoute) {
  const aspect = intentPlan.aspects.find((entry) => entry.id === aspectRoute.aspectId)

  return unique([...(aspect?.keywords ?? []), ...(aspectRoute.keywords ?? [])])
}

export function assembleSearchPlan({ intentPlan, sourceRoutes, discoveryLimit = 10 } = {}) {
  const aspects = Array.isArray(intentPlan?.aspects) ? intentPlan.aspects : []
  const normalizedIntentPlan = {
    ...intentPlan,
    aspects,
  }
  const aspectRoutes = Array.isArray(sourceRoutes?.aspectRoutes) ? sourceRoutes.aspectRoutes : []
  const sourcePlans = aspectRoutes.flatMap((aspectRoute) => {
    const keywords = collectAspectKeywords(normalizedIntentPlan, aspectRoute)

    return unique(aspectRoute.sourceKeys ?? []).map((sourceKey) => ({
      aspectId: aspectRoute.aspectId,
      sourceKey,
      keywords,
      discoveryLimit,
    }))
  })
  const keywords = unique(aspects.flatMap((aspect) => aspect.keywords ?? []))

  return {
    focusTopic: normalizedIntentPlan.focusTopic,
    keywords,
    sourcePlans,
    intentPlan: normalizedIntentPlan,
    sourceRoutes,
  }
}
