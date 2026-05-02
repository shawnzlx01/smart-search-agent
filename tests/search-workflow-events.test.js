import { expect, test } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createWorkflowRunner } from '../src/agents/workflow.js'
import { createTaskStore } from '../src/lib/task-store.js'

async function withTempDir(run) {
  const dir = await mkdtemp(join(tmpdir(), 'smart-search-agent-workflow-events-'))

  try {
    await run(dir)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

function createAcceptingResultValidator() {
  return {
    async validate({ attempt, taskId, requestId }) {
      return {
        isSatisfied: true,
        satisfactionScore: 0.94,
        coverageScore: 0.9,
        missingAspects: [],
        sourceGaps: [],
        retryKeywords: [],
        retrySourceAdvice: [],
        retryReason: '',
        decision: 'accept',
        validatorStage: 'test',
        attempt,
        taskId,
        requestId,
      }
    },
  }
}

function createDemoSourceCatalog() {
  return {
    buildDiscoveryCommands() {
      return [
        {
          source: 'demo',
          sourceKey: 'demo.search',
          argv: ['demo-search', 'AI Agent'],
          keyword: 'AI Agent',
        },
      ]
    },
    parseDiscoveryOutput() {
      return [
        {
          candidateId: 'candidate_demo_001',
          source: 'demo',
          sourceKey: 'demo.search',
          title: 'AI Agent 搜索产品更新',
          url: 'https://example.com/agent-search',
          rank: 1,
        },
      ]
    },
    buildDetailCommands(candidates) {
      return candidates.map((candidate) => ({
        source: 'demo',
        sourceKey: 'demo.article',
        argv: ['demo-read', candidate.url],
        candidateId: candidate.candidateId,
        targetRef: candidate.url,
      }))
    },
    normalizeItems({ taskId, candidates, detailRuns, createItemId }) {
      return candidates.map((candidate) => ({
        itemId: createItemId(),
        taskId,
        source: 'demo',
        sourceKey: 'demo.article',
        title: candidate.title,
        url: candidate.url,
        contentType: 'article',
        detailStatus: 'fetched',
        articleContent: 'AI Agent 搜索产品更新，覆盖实时检索、结果校验、报告生成等能力。',
        discoveryCommandId: 'cmd_discovery_demo',
        detailCommandIds: detailRuns.map((run) => run.commandId),
      }))
    },
  }
}

test('workflow publishes node, command, item, wiki, and task events', async () => {
  await withTempDir(async (dataDir) => {
    const publishedEvents = []
    const taskStore = createTaskStore({
      dataDir,
      publicBaseUrl: 'https://smart-search.local',
      generateTaskId: () => 'task_workflow_events',
    })
    const taskEvents = {
      async publish(taskId, type, payload) {
        publishedEvents.push({ taskId, type, payload })
      },
    }
    const taskRecord = await taskStore.createTask({
      query: 'AI Agent 搜索产品',
      requestId: 'req_workflow_events',
    })
    const workflowRunner = createWorkflowRunner({
      taskStore,
      taskEvents,
      sourceCatalog: createDemoSourceCatalog(),
      planner: {
        async plan() {
          return {
            focusTopic: 'AI Agent 搜索产品',
            keywords: ['AI Agent', '搜索产品'],
            sourcePlans: [
              {
                sourceKey: 'demo.search',
                keywords: ['AI Agent'],
                discoveryLimit: 1,
              },
            ],
          }
        },
      },
      evaluator: {
        async evaluate() {
          return {
            isMatch: true,
            score: 0.91,
            problems: [],
            keywordAdvice: [],
            sourceAdvice: [],
            retryReason: '',
          }
        },
      },
      resultValidator: createAcceptingResultValidator(),
      commandExecutor: {
        async execute(command) {
          return {
            stdout:
              command.phase === 'discovery'
                ? '[{"title":"AI Agent 搜索产品更新"}]'
                : '{"title":"AI Agent 搜索产品更新","body":"demo"}',
            stderr: '',
            exitCode: 0,
            durationMs: command.phase === 'discovery' ? 21 : 34,
          }
        },
      },
      wikiCompiler: {
        async compile() {
          return {
            pages: [
              {
                title: 'Index',
                pageType: 'index',
                summary: '入口页',
                relativePath: 'index.md',
                content: '# Index\n',
              },
            ],
          }
        },
      },
      itemQualityGate: ({ item }) => ({
        itemId: item.itemId,
        decision: 'accept',
        accepted: true,
        score: 1,
        reasons: [],
        matchedKeywords: ['AI Agent'],
        contentLength: item.articleContent.length,
        url: item.url,
      }),
    })

    await workflowRunner.runTask(taskRecord.taskId)

    const eventTypes = publishedEvents.map((event) => event.type)

    expect(eventTypes).toEqual(
      expect.arrayContaining([
        'node.started',
        'node.completed',
        'command.started',
        'command.completed',
        'item.accepted',
        'wiki.completed',
        'task.completed',
      ])
    )
    expect(publishedEvents.every((event) => event.taskId === 'task_workflow_events')).toBe(true)
    expect(publishedEvents).toContainEqual(
      expect.objectContaining({
        type: 'command.completed',
        payload: expect.objectContaining({
          phase: 'discovery',
          sourceKey: 'demo.search',
          status: 'succeeded',
          durationMs: 21,
          exitCode: 0,
          stdoutPreview: '[{"title":"AI Agent 搜索产品更新"}]',
          stderrPreview: '',
        }),
      })
    )
    expect(publishedEvents).toContainEqual(
      expect.objectContaining({
        type: 'item.accepted',
        payload: expect.objectContaining({
          source: 'demo',
          sourceKey: 'demo.article',
          title: 'AI Agent 搜索产品更新',
          url: 'https://example.com/agent-search',
          detailStatus: 'fetched',
        }),
      })
    )
    expect(publishedEvents).toContainEqual(
      expect.objectContaining({
        type: 'task.completed',
        payload: expect.objectContaining({
          finalStatus: 'completed',
          itemCount: 1,
          errorCount: 0,
        }),
      })
    )
  })
})
