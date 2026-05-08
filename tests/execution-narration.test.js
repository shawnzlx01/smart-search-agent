import { expect, test } from 'bun:test'
import {
  applyNarrationEvent,
  createExecutionNarrationState,
  formatNarrationProgress,
  getNarrationPhaseLabel,
} from '../public/assets/execution-narration.js'

test('formatNarrationProgress reports total completed running failed and remaining commands', () => {
  expect(
    formatNarrationProgress({
      total: 5,
      completed: 3,
      running: 1,
      failed: 1,
    })
  ).toEqual({
    total: 5,
    completed: 3,
    running: 1,
    failed: 1,
    remaining: 1,
    percent: 60,
    label: '已完成 3/5，进行中 1 个，失败 1 个，还剩 1 个',
  })
})

test('narration turns planned discovery commands into an agent progress report', () => {
  const state = createExecutionNarrationState()

  applyNarrationEvent(state, {
    type: 'task.started',
    createdAt: '2026-05-06T10:00:00.000Z',
    payload: {
      query: 'AI Agent 搜索产品',
    },
  })
  applyNarrationEvent(state, {
    type: 'node.completed',
    createdAt: '2026-05-06T10:00:01.000Z',
    payload: {
      node: 'buildDiscoveryCommands',
      status: 'completed',
      summary: {
        commandCount: 3,
        sourceKeys: ['github.search', 'news.search'],
      },
    },
  })
  const view = applyNarrationEvent(state, {
    type: 'node.started',
    createdAt: '2026-05-06T10:00:02.000Z',
    payload: {
      node: 'runDiscovery',
      phase: 'discovering',
    },
  })

  expect(view.status).toBe('running')
  expect(view.title).toBe('Agent 正在执行搜索发现')
  expect(view.message).toBe('我已经准备好 3 个搜索发现命令，会按来源逐步发现候选结果。')
  expect(view.progress).toEqual({
    total: 3,
    completed: 0,
    running: 0,
    failed: 0,
    remaining: 3,
    percent: 0,
    label: '已完成 0/3，还剩 3 个',
  })
  expect(view.steps.at(-1)).toMatchObject({
    kind: 'stage',
    label: '开始执行搜索发现',
    status: 'running',
  })
})

test('narration updates command progress without exposing raw command text as the main message', () => {
  const state = createExecutionNarrationState()

  applyNarrationEvent(state, {
    type: 'node.completed',
    payload: {
      node: 'buildDiscoveryCommands',
      status: 'completed',
      summary: {
        commandCount: 2,
      },
    },
  })
  applyNarrationEvent(state, {
    type: 'command.started',
    createdAt: '2026-05-06T10:00:03.000Z',
    payload: {
      commandId: 'cmd_1',
      phase: 'discovery',
      sourceKey: 'github.search',
      keyword: 'AI Agent',
      argv: ['search-cli', '--query', 'AI Agent'],
    },
  })
  const view = applyNarrationEvent(state, {
    type: 'command.completed',
    createdAt: '2026-05-06T10:00:04.000Z',
    payload: {
      commandId: 'cmd_1',
      phase: 'discovery',
      sourceKey: 'github.search',
      keyword: 'AI Agent',
      status: 'succeeded',
      durationMs: 1200,
      exitCode: 0,
      argv: ['search-cli', '--query', 'AI Agent'],
    },
  })

  expect(view.message).toBe('搜索发现进度：已完成 1/2，还剩 1 个。')
  expect(view.currentAction).toBe('刚完成 github.search 的关键词「AI Agent」，耗时 1.2s。')
  expect(view.currentAction).not.toContain('search-cli')
  expect(view.progress).toMatchObject({
    total: 2,
    completed: 1,
    running: 0,
    failed: 0,
    remaining: 1,
    percent: 50,
  })
  expect(view.steps.at(-1)).toMatchObject({
    kind: 'command',
    label: '完成关键词搜索：AI Agent',
    status: 'completed',
    detail: 'github.search · 1.2s',
  })
})

test('narration labels detail command batches and failed commands clearly', () => {
  const state = createExecutionNarrationState()

  applyNarrationEvent(state, {
    type: 'node.completed',
    payload: {
      node: 'buildDetailCommands',
      status: 'completed',
      summary: {
        commandCount: 2,
      },
    },
  })
  applyNarrationEvent(state, {
    type: 'command.started',
    payload: {
      commandId: 'cmd_detail_1',
      phase: 'detail',
      sourceKey: 'web.article',
      targetRef: 'https://example.com/a',
    },
  })
  const view = applyNarrationEvent(state, {
    type: 'command.completed',
    payload: {
      commandId: 'cmd_detail_1',
      phase: 'detail',
      sourceKey: 'web.article',
      targetRef: 'https://example.com/a',
      status: 'failed',
      durationMs: 900,
      exitCode: 1,
    },
  })

  expect(getNarrationPhaseLabel('detail')).toBe('详情抓取')
  expect(view.message).toBe('详情抓取进度：已完成 1/2，失败 1 个，还剩 1 个。')
  expect(view.currentAction).toBe('web.article 的目标 https://example.com/a 抓取失败，我会继续处理剩余目标。')
  expect(view.steps.at(-1)).toMatchObject({
    label: '抓取失败：https://example.com/a',
    status: 'failed',
  })
})

test('narration exposes a complete command list with folded result details', () => {
  const state = createExecutionNarrationState()

  applyNarrationEvent(state, {
    type: 'node.completed',
    payload: {
      node: 'buildDiscoveryCommands',
      status: 'completed',
      summary: {
        commandCount: 2,
      },
    },
  })
  applyNarrationEvent(state, {
    type: 'command.started',
    payload: {
      commandId: 'cmd_discovery_1',
      phase: 'discovery',
      sourceKey: 'github.search',
      keyword: 'AI Agent',
      argv: ['search-cli', '--query', 'AI Agent'],
    },
  })
  applyNarrationEvent(state, {
    type: 'tool.output.delta',
    payload: {
      commandId: 'cmd_discovery_1',
      stream: 'stdout',
      content: '[{"title":"AI Agent 搜索产品"}]',
    },
  })
  const view = applyNarrationEvent(state, {
    type: 'command.completed',
    payload: {
      commandId: 'cmd_discovery_1',
      phase: 'discovery',
      sourceKey: 'github.search',
      keyword: 'AI Agent',
      status: 'succeeded',
      durationMs: 1200,
      exitCode: 0,
      argv: ['search-cli', '--query', 'AI Agent'],
      stdoutPreview: '[{"title":"AI Agent 搜索产品"}]',
      stderrPreview: '',
    },
  })

  expect(view.commands).toEqual([
    {
      commandId: 'cmd_discovery_1',
      phase: 'discovery',
      source: 'github.search',
      label: '关键词搜索：AI Agent',
      status: 'succeeded',
      statusLabel: '成功',
      duration: '1.2s',
      exitCode: 0,
      argvText: '$ search-cli --query AI Agent',
      resultText: 'stdout:\n[{"title":"AI Agent 搜索产品"}]',
    },
  ])
})

test('narration attaches command details to the matching timeline step', () => {
  const state = createExecutionNarrationState()

  applyNarrationEvent(state, {
    type: 'node.completed',
    payload: {
      node: 'buildDiscoveryCommands',
      status: 'completed',
      summary: {
        commandCount: 1,
      },
    },
  })
  applyNarrationEvent(state, {
    type: 'command.started',
    payload: {
      commandId: 'cmd_discovery_1',
      phase: 'discovery',
      sourceKey: 'github.search',
      keyword: 'AI Agent',
      argv: ['search-cli', '--query', 'AI Agent'],
    },
  })
  const view = applyNarrationEvent(state, {
    type: 'command.completed',
    payload: {
      commandId: 'cmd_discovery_1',
      phase: 'discovery',
      sourceKey: 'github.search',
      keyword: 'AI Agent',
      status: 'succeeded',
      durationMs: 1200,
      exitCode: 0,
      argv: ['search-cli', '--query', 'AI Agent'],
      stdoutPreview: '[{"title":"AI Agent 搜索产品"}]',
    },
  })

  expect(view.steps.at(-1)).toMatchObject({
    kind: 'command',
    commandId: 'cmd_discovery_1',
    label: '完成关键词搜索：AI Agent',
    commands: [
      {
        commandId: 'cmd_discovery_1',
        label: '关键词搜索：AI Agent',
        statusLabel: '成功',
        argvText: '$ search-cli --query AI Agent',
        resultText: 'stdout:\n[{"title":"AI Agent 搜索产品"}]',
      },
    ],
  })
})

test('narration keeps all commands in execution order while progress changes', () => {
  const state = createExecutionNarrationState()

  applyNarrationEvent(state, {
    type: 'node.completed',
    payload: {
      node: 'buildDetailCommands',
      status: 'completed',
      summary: {
        commandCount: 2,
      },
    },
  })
  applyNarrationEvent(state, {
    type: 'command.started',
    payload: {
      commandId: 'cmd_detail_1',
      phase: 'detail',
      sourceKey: 'web.article',
      targetRef: 'https://example.com/a',
      argv: ['read-cli', 'https://example.com/a'],
    },
  })
  applyNarrationEvent(state, {
    type: 'command.completed',
    payload: {
      commandId: 'cmd_detail_1',
      phase: 'detail',
      sourceKey: 'web.article',
      targetRef: 'https://example.com/a',
      status: 'failed',
      durationMs: 900,
      exitCode: 1,
      argv: ['read-cli', 'https://example.com/a'],
      stderrPreview: 'HTTP 403',
    },
  })
  const view = applyNarrationEvent(state, {
    type: 'command.started',
    payload: {
      commandId: 'cmd_detail_2',
      phase: 'detail',
      sourceKey: 'web.article',
      targetRef: 'https://example.com/b',
      argv: ['read-cli', 'https://example.com/b'],
    },
  })

  expect(view.progress).toMatchObject({
    total: 2,
    completed: 1,
    running: 1,
    failed: 1,
    remaining: 0,
  })
  expect(view.commands.map((command) => command.commandId)).toEqual(['cmd_detail_1', 'cmd_detail_2'])
  expect(view.commands.map((command) => command.statusLabel)).toEqual(['失败', '执行中'])
  expect(view.commands[0].resultText).toBe('stderr:\nHTTP 403')
  expect(view.commands[1].resultText).toBe('等待命令输出...')
})

test('narration reports accepted evidence and data-ready transitions as agent thinking', () => {
  const state = createExecutionNarrationState()

  const evidenceView = applyNarrationEvent(state, {
    type: 'item.accepted',
    payload: {
      title: 'DeerFlow GitHub 项目',
      sourceKey: 'github.article',
      score: 0.95,
    },
  })

  expect(evidenceView.title).toBe('Agent 找到可用证据')
  expect(evidenceView.message).toBe('我保留了一个可用来源：「DeerFlow GitHub 项目」。')
  expect(evidenceView.currentAction).toBe('正在继续抓取和筛选剩余来源。')
  expect(evidenceView.steps.at(-1)).toMatchObject({
    kind: 'evidence',
    label: '保留证据：DeerFlow GitHub 项目',
    status: 'completed',
    detail: 'github.article · 质量分 0.95',
  })

  const dataReadyView = applyNarrationEvent(state, {
    type: 'task.data_ready',
    payload: {
      itemCount: 3,
      errorCount: 1,
      reportStatus: 'compiling',
    },
  })

  expect(dataReadyView.title).toBe('Agent 已抓取到可用资料')
  expect(dataReadyView.message).toBe('我已经保留 3 条可用证据，正在整理报告。')
  expect(dataReadyView.currentAction).toBe('右侧数据面板可以先查看已抓取来源。')
  expect(dataReadyView.steps.at(-1)).toMatchObject({
    kind: 'stage',
    label: '资料可用',
    status: 'completed',
    detail: '有效证据 3 条 · 错误/重试 1 个',
  })

  const wikiView = applyNarrationEvent(state, {
    type: 'wiki.completed',
    payload: {
      pageCount: 4,
    },
  })

  expect(wikiView.title).toBe('Agent 已生成调研结果')
  expect(wikiView.message).toBe('报告已生成 4 个页面，我会整理最终回答和关键证据。')
  expect(wikiView.message).not.toMatch(/\u53ef\u8ffd\u6eaf|\u8ffd\u6eaf/)
})

test('narration reports skipped wiki compilation without saying the report is still running', () => {
  const state = createExecutionNarrationState()

  const view = applyNarrationEvent(state, {
    type: 'task.data_ready',
    payload: {
      itemCount: 2,
      errorCount: 0,
      reportStatus: 'skipped',
    },
  })

  expect(view.title).toBe('Agent 已抓取到可用资料')
  expect(view.message).toBe('我已经保留 2 条可用证据，已跳过报告生成。')
  expect(view.message).not.toContain('正在整理报告')
  expect(view.currentAction).toBe('右侧数据面板可以先查看已抓取来源。')
  expect(view.steps.at(-1)).toMatchObject({
    kind: 'stage',
    label: '资料可用',
    status: 'completed',
    detail: '有效证据 2 条',
  })
})
