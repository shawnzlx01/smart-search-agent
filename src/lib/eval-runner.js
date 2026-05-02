import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { buildEvalSummary, renderEvalReport } from './run-report.js'

async function readJson(path) {
  return JSON.parse(await readFile(path, 'utf8'))
}

async function writeJson(path, value) {
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, JSON.stringify(value, null, 2))
}

function normalizeEvalCase(value, fileName) {
  if (!value?.caseId) {
    throw new Error(`EVAL_CASE_ID_REQUIRED:${fileName}`)
  }

  if (!value?.query) {
    throw new Error(`EVAL_CASE_QUERY_REQUIRED:${value.caseId}`)
  }

  return {
    mustCover: [],
    preferredSources: [],
    minItemCount: 1,
    notes: '',
    ...value,
  }
}

async function loadEvalCases(casesDir) {
  const entries = (await readdir(casesDir))
    .filter((entry) => entry.endsWith('.json'))
    .sort()
  const cases = []

  for (const entry of entries) {
    cases.push(normalizeEvalCase(await readJson(join(casesDir, entry)), entry))
  }

  return cases.sort((left, right) => left.caseId.localeCompare(right.caseId))
}

function normalizeCaseResult(evalCase, result, startedAt, finishedAt) {
  const latencyMs = Date.parse(finishedAt) - Date.parse(startedAt)

  return {
    caseId: evalCase.caseId,
    query: evalCase.query,
    mustCover: evalCase.mustCover,
    preferredSources: evalCase.preferredSources,
    minItemCount: evalCase.minItemCount,
    startedAt,
    finishedAt,
    latencyMs: Number.isNaN(latencyMs) ? null : Math.max(0, latencyMs),
    ...result,
  }
}

export function createEvalRunner({
  casesDir = join(process.cwd(), 'evals', 'cases'),
  reportsDir = join(process.cwd(), 'evals', 'reports'),
  runCase,
  now = () => new Date().toISOString(),
} = {}) {
  if (typeof runCase !== 'function') {
    throw new Error('EVAL_RUN_CASE_REQUIRED')
  }

  async function run() {
    const evalCases = await loadEvalCases(casesDir)
    const caseResults = []

    for (const evalCase of evalCases) {
      const startedAt = now()
      const result = await runCase(evalCase)
      const finishedAt = now()
      caseResults.push(normalizeCaseResult(evalCase, result, startedAt, finishedAt))
    }

    const summary = buildEvalSummary(caseResults)
    const report = {
      generatedAt: now(),
      summary,
      cases: caseResults,
    }

    await mkdir(reportsDir, { recursive: true })
    await writeJson(join(reportsDir, 'latest.json'), report)
    await writeFile(join(reportsDir, 'latest.md'), renderEvalReport(report))

    return report
  }

  return {
    run,
  }
}
