import { expect, test } from 'bun:test'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createEvalRunner } from '../src/lib/eval-runner.js'

async function withTempDir(run) {
  const dir = await mkdtemp(join(tmpdir(), 'smart-search-agent-evals-'))

  try {
    await run(dir)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

test('eval runner loads cases, runs them, and writes aggregate json and markdown reports', async () => {
  await withTempDir(async (dir) => {
    const casesDir = join(dir, 'cases')
    const reportsDir = join(dir, 'reports')
    await mkdir(casesDir, { recursive: true })
    await writeFile(
      join(casesDir, 'ai-agent-news.json'),
      JSON.stringify(
        {
          caseId: 'ai-agent-news',
          query: 'AI Agent 行业资讯和产品发布',
          mustCover: ['行业资讯', '产品发布'],
          preferredSources: ['36kr.search'],
          minItemCount: 2,
        },
        null,
        2
      )
    )
    await writeFile(
      join(casesDir, 'ai-agent-discussion.json'),
      JSON.stringify(
        {
          caseId: 'ai-agent-discussion',
          query: 'AI Agent 用户讨论',
          mustCover: ['用户讨论'],
          preferredSources: ['zhihu.search', 'weibo.search'],
          minItemCount: 1,
        },
        null,
        2
      )
    )

    const runner = createEvalRunner({
      casesDir,
      reportsDir,
      async runCase(evalCase) {
        if (evalCase.caseId === 'ai-agent-news') {
          return {
            taskId: 'task_eval_news',
            finalStatus: 'completed',
            retryCount: 1,
            plannerAttemptCount: 2,
            planPassed: true,
            postCrawlPassed: true,
            satisfactionScore: 0.91,
            coverageScore: 0.88,
            itemCount: 3,
            sourceDiversity: 2,
            latencyMs: 120,
          }
        }

        return {
          taskId: 'task_eval_discussion',
          finalStatus: 'failed',
          retryCount: 2,
          plannerAttemptCount: 3,
          planPassed: true,
          postCrawlPassed: false,
          satisfactionScore: 0.4,
          coverageScore: 0.35,
          itemCount: 0,
          sourceDiversity: 0,
          latencyMs: 240,
        }
      },
    })

    const report = await runner.run()
    const jsonReport = JSON.parse(await readFile(join(reportsDir, 'latest.json'), 'utf8'))
    const markdownReport = await readFile(join(reportsDir, 'latest.md'), 'utf8')

    expect(report.summary).toEqual(
      expect.objectContaining({
        caseCount: 2,
        completedCount: 1,
        planPassRate: 1,
        postCrawlPassRate: 0.5,
        retrySuccessRate: 0.5,
        avgRetryCount: 1.5,
        avgSatisfactionScore: 0.655,
      })
    )
    expect(jsonReport.cases.map((entry) => entry.caseId)).toEqual([
      'ai-agent-discussion',
      'ai-agent-news',
    ])
    expect(markdownReport).toContain('# Smart Search Eval Report')
    expect(markdownReport).toContain('| ai-agent-news | completed |')
    expect(markdownReport).toContain('| ai-agent-discussion | failed |')
  })
})
