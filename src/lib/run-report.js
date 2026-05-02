function latest(entries = []) {
  return Array.isArray(entries) && entries.length > 0 ? entries.at(-1) : null
}

function average(values) {
  const numericValues = values.filter((value) => Number.isFinite(value))

  if (numericValues.length === 0) {
    return 0
  }

  return Number(
    (numericValues.reduce((sum, value) => sum + value, 0) / numericValues.length).toFixed(3)
  )
}

export function buildRunScore(taskRecord) {
  const latestPlanEval = latest(taskRecord.evaluationAttempts)
  const latestResultValidation = latest(taskRecord.resultValidationAttempts)

  return {
    taskId: taskRecord.taskId,
    finalStatus: taskRecord.status,
    retryCount: taskRecord.retryCount,
    plannerAttemptCount: taskRecord.plannerAttempts.length,
    evaluationAttemptCount: taskRecord.evaluationAttempts.length,
    resultValidationAttemptCount: taskRecord.resultValidationAttempts.length,
    planPassRate: latestPlanEval?.isMatch ? 1 : 0,
    postCrawlPassRate: latestResultValidation?.decision === 'accept' ? 1 : 0,
    itemCount: taskRecord.itemIndex.length,
    errorCount: taskRecord.errors.length,
    satisfactionScore: latestResultValidation?.satisfactionScore ?? null,
    coverageScore: latestResultValidation?.coverageScore ?? null,
  }
}

export function renderRunReport(taskRecord) {
  const latestPlan = latest(taskRecord.plannerAttempts)
  const latestPlanEval = latest(taskRecord.evaluationAttempts)
  const latestResultValidation = latest(taskRecord.resultValidationAttempts)
  const timeline = (taskRecord.traceEvents ?? [])
    .map((event) => {
      const decision = event.decision ? ` | decision=${event.decision}` : ''
      const duration = Number.isFinite(event.durationMs) ? ` | ${event.durationMs}ms` : ''
      return `- ${event.node} | ${event.status} | attempt=${event.attempt ?? 'n/a'}${decision}${duration}`
    })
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
    `- keywords: ${(latestPlan?.keywords ?? []).join('、') || 'n/a'}`,
    '',
    '## 计划评估',
    '',
    `- isMatch: ${latestPlanEval?.isMatch ?? 'n/a'}`,
    `- score: ${latestPlanEval?.score ?? 'n/a'}`,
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
    timeline || '- 暂无事件',
    '',
  ].join('\n')
}

export function buildEvalSummary(results) {
  const rows = Array.isArray(results) ? results : []
  const completedRows = rows.filter((result) => result.finalStatus === 'completed')
  const retriedRows = rows.filter((result) => result.retryCount > 0)
  const retrySuccessRows = retriedRows.filter((result) => result.finalStatus === 'completed')

  return {
    caseCount: rows.length,
    completedCount: completedRows.length,
    planPassRate: rows.length === 0 ? 0 : average(rows.map((result) => (result.planPassed ? 1 : 0))),
    postCrawlPassRate:
      rows.length === 0 ? 0 : average(rows.map((result) => (result.postCrawlPassed ? 1 : 0))),
    retrySuccessRate:
      retriedRows.length === 0
        ? 0
        : average(retriedRows.map((result) => (retrySuccessRows.includes(result) ? 1 : 0))),
    avgRetryCount: average(rows.map((result) => result.retryCount)),
    avgLatencyMs: average(rows.map((result) => result.latencyMs)),
    avgCoverageScore: average(rows.map((result) => result.coverageScore)),
    avgSatisfactionScore: average(rows.map((result) => result.satisfactionScore)),
    avgSourceDiversity: average(rows.map((result) => result.sourceDiversity)),
  }
}

export function renderEvalReport({ summary, cases }) {
  const rows = cases
    .map(
      (entry) =>
        `| ${entry.caseId} | ${entry.finalStatus} | ${entry.retryCount} | ${entry.satisfactionScore ?? 'n/a'} | ${entry.coverageScore ?? 'n/a'} |`
    )
    .join('\n')

  return [
    '# Smart Search Eval Report',
    '',
    `- caseCount: ${summary.caseCount}`,
    `- completedCount: ${summary.completedCount}`,
    `- planPassRate: ${summary.planPassRate}`,
    `- postCrawlPassRate: ${summary.postCrawlPassRate}`,
    `- retrySuccessRate: ${summary.retrySuccessRate}`,
    `- avgRetryCount: ${summary.avgRetryCount}`,
    '',
    '| caseId | status | retryCount | satisfactionScore | coverageScore |',
    '| --- | --- | ---: | ---: | ---: |',
    rows,
    '',
  ].join('\n')
}
