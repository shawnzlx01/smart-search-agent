import { expect, test } from 'bun:test'
import { createApp } from '../src/app.js'

function createTestConfig() {
  return {
    corsOrigin: '*',
    nodeEnv: 'test',
    dataDir: 'data',
    publicBaseUrl: 'https://smart-search.local',
  }
}

test('GET / serves the product workspace page', async () => {
  const searchService = {
    async createTask() {
      throw new Error('not used')
    },
    async getTask() {
      throw new Error('not used')
    },
    async getTaskDetail() {
      throw new Error('not used')
    },
  }
  const app = createApp(createTestConfig(), { searchService })
  const response = await app.request('http://localhost/')
  const body = await response.text()
  const scriptResponse = await app.request('http://localhost/assets/app.js')
  const scriptBody = await scriptResponse.text()
  const styleResponse = await app.request('http://localhost/assets/app.css')
  const styleBody = await styleResponse.text()

  expect(response.status).toBe(200)
  expect(response.headers.get('content-type')).toContain('text/html')
  expect(body).toContain('Smart Search Agent')
  expect(body).toContain('smart-search-root')
  expect(body).not.toContain(['agent', 'demo', 'root'].join('-'))
  expect(body).toContain('task-sidebar')
  expect(body).toContain('chat-workspace')
  expect(body).toContain('artifactPanel')
  expect(body).toContain('id="artifactPanel" class="artifact-panel" aria-label="Crawl data" hidden')
  expect(body).toContain('workspace-header')
  expect(body).toContain('<h1>搜索智能体</h1>')
  expect(body).toContain('调研工作台')
  expect(body).toContain('把问题转成搜索计划、资料抓取和最终回答，过程清晰，结果可用。')
  expect(body).not.toContain('\u53ef\u8ffd\u6eaf\u5bf9\u8bdd')
  expect(body).not.toContain('\u6bcf\u4e00\u6b65\u90fd\u770b\u5f97\u89c1')
  expect(body).toContain('爬取数据')
  expect(body).toContain('打开最近任务')
  expect(body).toContain('recentTasksPanel')
  expect(body).toContain('searchForm')
  expect(body).not.toContain('演示')
  expect(scriptBody).toContain('打开最近任务')
  expect(scriptBody).toContain('爬取数据')
  expect(scriptBody).toContain('task.data_ready')
  expect(scriptBody).toContain('资料可用')
  expect(scriptBody).toContain('已跳过')
  expect(scriptBody).toContain('collectPersistedTaskArticles')
  expect(scriptBody).not.toContain('applyCrawlDataEvent')
  expect(scriptBody).toContain('renderArtifactList')
  expect(scriptBody).toContain('artifactPanel.hidden = !open')
  expect(scriptBody).toContain('article-results')
  expect(scriptBody).toContain('artifact-list')
  expect(scriptBody).toContain('agent-narration-sticky-head')
  expect(scriptBody).toContain('narration-step-commands')
  expect(scriptBody).not.toContain(['命令', '执行', '清单'].join(''))
  expect(scriptBody).not.toContain('演示')
  expect(styleBody).toContain('grid-template-columns: 260px minmax(460px, 1fr);')
  expect(styleBody).toContain('grid-template-columns: 260px minmax(460px, 1fr) minmax(340px, 400px);')
  expect(styleBody).toContain('.agent-narration-sticky-head')
  expect(styleBody).toContain('position: sticky;')
})

test('GET /health and /api/ping are not exposed', async () => {
  const searchService = {
    async createTask() {
      throw new Error('not used')
    },
    async getTask() {
      throw new Error('not used')
    },
  }
  const app = createApp(createTestConfig(), { searchService })

  for (const path of ['/health', '/api/ping']) {
    const response = await app.request(`http://localhost${path}`, {
      headers: {
        'X-Request-Id': `req_no_${path.replaceAll('/', '_')}`,
      },
    })
    const body = await response.json()

    expect(response.status).toBe(404)
    expect(body).toEqual({
      code: 404,
      message: 'NOT_FOUND',
      requestId: `req_no_${path.replaceAll('/', '_')}`,
    })
  }
})

test('POST /api/search creates a task and returns a poll url', async () => {
  const searchService = {
    async createTask({ query, requestId }) {
      expect(query).toBe('AI 视频生成')
      expect(requestId).toBe('req_search_create')

      return {
        taskId: 'task_demo_001',
        status: 'queued',
        pollUrl: '/api/search/task_demo_001',
      }
    },
    async getTask() {
      throw new Error('not used')
    },
  }
  const app = createApp(createTestConfig(), { searchService })
  const response = await app.request('http://localhost/api/search', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Request-Id': 'req_search_create',
    },
    body: JSON.stringify({ query: 'AI 视频生成' }),
  })
  const body = await response.json()

  expect(response.status).toBe(202)
  expect(body).toEqual({
    taskId: 'task_demo_001',
    status: 'queued',
    pollUrl: '/api/search/task_demo_001',
    requestId: 'req_search_create',
  })
})

test('POST /api/search rejects an empty query', async () => {
  const searchService = {
    async createTask() {
      throw new Error('not used')
    },
    async getTask() {
      throw new Error('not used')
    },
  }
  const app = createApp(createTestConfig(), { searchService })
  const response = await app.request('http://localhost/api/search', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Request-Id': 'req_search_invalid',
    },
    body: JSON.stringify({ query: '   ' }),
  })
  const body = await response.json()

  expect(response.status).toBe(400)
  expect(body).toEqual({
    code: 400,
    message: 'INVALID_QUERY',
    requestId: 'req_search_invalid',
  })
})

test('GET /api/search/:taskId returns the current task summary', async () => {
  const searchService = {
    async createTask() {
      throw new Error('not used')
    },
    async getTask(taskId) {
      expect(taskId).toBe('task_demo_001')

      return {
        taskId,
        status: 'planning',
        progress: {
          phase: 'planning',
          discoveryTotal: 0,
          discoveryDone: 0,
          detailTotal: 0,
          detailDone: 0,
          itemCount: 0,
        },
        activeNode: 'evaluator',
        lastEventAt: '2026-04-23T09:00:00.000Z',
        planSummary: {
          focusTopic: 'AI 视频生成',
          keywords: ['AI 视频生成'],
          sources: ['youtube.search', 'zhihu.search'],
        },
        errorCount: 0,
      }
    },
    async getTaskDetail() {
      throw new Error('not used')
    },
  }
  const app = createApp(createTestConfig(), { searchService })
  const response = await app.request('http://localhost/api/search/task_demo_001', {
    headers: {
      'X-Request-Id': 'req_search_status',
    },
  })
  const body = await response.json()

  expect(response.status).toBe(200)
  expect(body).toEqual({
    taskId: 'task_demo_001',
    status: 'planning',
    progress: {
      phase: 'planning',
      discoveryTotal: 0,
      discoveryDone: 0,
      detailTotal: 0,
      detailDone: 0,
      itemCount: 0,
    },
    activeNode: 'evaluator',
    lastEventAt: '2026-04-23T09:00:00.000Z',
    planSummary: {
      focusTopic: 'AI 视频生成',
      keywords: ['AI 视频生成'],
      sources: ['youtube.search', 'zhihu.search'],
    },
    errorCount: 0,
    requestId: 'req_search_status',
  })
})

test('GET /api/search/:taskId/detail returns the current task detail', async () => {
  const searchService = {
    async createTask() {
      throw new Error('not used')
    },
    async getTask() {
      throw new Error('not used')
    },
    async getTaskDetail(taskId) {
      expect(taskId).toBe('task_demo_001')

      return {
        taskId,
        status: 'completed_with_errors',
        progress: {
          phase: 'completed_with_errors',
          discoveryTotal: 1,
          discoveryDone: 1,
          detailTotal: 1,
          detailDone: 1,
          itemCount: 1,
        },
        activeNode: null,
        lastEventAt: '2026-04-23T09:01:00.000Z',
        itemCount: 1,
        errorCount: 1,
        wiki: {
          indexUrl: 'https://smart-search.local/data/tasks/task_demo_001/wiki/index.md',
          overviewUrl: 'https://smart-search.local/data/tasks/task_demo_001/wiki/overview.md',
          pageCount: 2,
          pages: [
            {
              title: 'Index',
              pageType: 'index',
              url: 'https://smart-search.local/data/tasks/task_demo_001/wiki/index.md',
            },
            {
              title: 'Overview',
              pageType: 'overview',
              url: 'https://smart-search.local/data/tasks/task_demo_001/wiki/overview.md',
            },
          ],
        },
        platforms: [
          {
            platform: '36kr',
            files: [
              {
                name: 'demo.md',
                fileType: 'markdown',
                phase: null,
                url: 'https://smart-search.local/data/tasks/task_demo_001/36kr/demo.md',
              },
            ],
          },
        ],
      }
    },
  }
  const app = createApp(createTestConfig(), { searchService })
  const response = await app.request('http://localhost/api/search/task_demo_001/detail', {
    headers: {
      'X-Request-Id': 'req_search_detail',
    },
  })
  const body = await response.json()

  expect(response.status).toBe(200)
  expect(body).toEqual({
    taskId: 'task_demo_001',
    status: 'completed_with_errors',
    progress: {
      phase: 'completed_with_errors',
      discoveryTotal: 1,
      discoveryDone: 1,
      detailTotal: 1,
      detailDone: 1,
      itemCount: 1,
    },
    activeNode: null,
    lastEventAt: '2026-04-23T09:01:00.000Z',
    itemCount: 1,
    errorCount: 1,
    wiki: {
      indexUrl: 'https://smart-search.local/data/tasks/task_demo_001/wiki/index.md',
      overviewUrl: 'https://smart-search.local/data/tasks/task_demo_001/wiki/overview.md',
      pageCount: 2,
      pages: [
        {
          title: 'Index',
          pageType: 'index',
          url: 'https://smart-search.local/data/tasks/task_demo_001/wiki/index.md',
        },
        {
          title: 'Overview',
          pageType: 'overview',
          url: 'https://smart-search.local/data/tasks/task_demo_001/wiki/overview.md',
        },
      ],
    },
    platforms: [
      {
        platform: '36kr',
        files: [
          {
            name: 'demo.md',
            fileType: 'markdown',
            phase: null,
            url: 'https://smart-search.local/data/tasks/task_demo_001/36kr/demo.md',
          },
        ],
      },
    ],
    requestId: 'req_search_detail',
  })
})

test('GET /api/search/tasks returns recent workspace tasks', async () => {
  const searchService = {
    async createTask() {
      throw new Error('not used')
    },
    async getTask() {
      throw new Error('not used')
    },
    async getTaskDetail() {
      throw new Error('not used')
    },
    async listRecentTasks({ limit }) {
      expect(limit).toBe(3)

      return [
        {
          taskId: 'task_recent_001',
          query: 'AI 视频生成工具',
          status: 'completed_with_errors',
          createdAt: '2026-04-30T03:00:00.000Z',
          finishedAt: '2026-04-30T03:30:00.000Z',
          itemCount: 4,
          errorCount: 2,
          wiki: {
            pageCount: 8,
            indexUrl: 'https://smart-search.local/data/tasks/task_recent_001/wiki/index.md',
          },
        },
      ]
    },
  }
  const app = createApp(createTestConfig(), { searchService })
  const response = await app.request('http://localhost/api/search/tasks?limit=3', {
    headers: {
      'X-Request-Id': 'req_recent_tasks',
    },
  })
  const body = await response.json()

  expect(response.status).toBe(200)
  expect(body).toEqual({
    tasks: [
      {
        taskId: 'task_recent_001',
        query: 'AI 视频生成工具',
        status: 'completed_with_errors',
        createdAt: '2026-04-30T03:00:00.000Z',
        finishedAt: '2026-04-30T03:30:00.000Z',
        itemCount: 4,
        errorCount: 2,
        wiki: {
          pageCount: 8,
          indexUrl: 'https://smart-search.local/data/tasks/task_recent_001/wiki/index.md',
        },
      },
    ],
    requestId: 'req_recent_tasks',
  })
})

test('GET /api/search/:taskId/commands/:commandId returns command detail', async () => {
  const searchService = {
    async createTask() {
      throw new Error('not used')
    },
    async getTask() {
      throw new Error('not used')
    },
    async getTaskDetail() {
      throw new Error('not used')
    },
    async getCommandDetail(taskId, commandId) {
      expect(taskId).toBe('task_demo_001')
      expect(commandId).toBe('cmd_detail_001')

      return {
        taskId,
        commandId,
        phase: 'detail',
        source: 'google',
        sourceKey: 'web.read',
        keyword: null,
        targetRef: 'https://example.com/agent',
        status: 'succeeded',
        argv: ['opencli', 'web', 'read', 'https://example.com/agent'],
        exitCode: 0,
        durationMs: 1200,
        stdout: '{"title":"Agent"}',
        stderr: '',
      }
    },
  }
  const app = createApp(createTestConfig(), { searchService })
  const response = await app.request(
    'http://localhost/api/search/task_demo_001/commands/cmd_detail_001',
    {
      headers: {
        'X-Request-Id': 'req_command_detail',
      },
    }
  )
  const body = await response.json()

  expect(response.status).toBe(200)
  expect(body).toEqual({
    taskId: 'task_demo_001',
    commandId: 'cmd_detail_001',
    phase: 'detail',
    source: 'google',
    sourceKey: 'web.read',
    keyword: null,
    targetRef: 'https://example.com/agent',
    status: 'succeeded',
    argv: ['opencli', 'web', 'read', 'https://example.com/agent'],
    exitCode: 0,
    durationMs: 1200,
    stdout: '{"title":"Agent"}',
    stderr: '',
    requestId: 'req_command_detail',
  })
})

test('GET /api/search/:taskId/commands/:commandId returns 404 when command is missing', async () => {
  const searchService = {
    async createTask() {
      throw new Error('not used')
    },
    async getTask() {
      throw new Error('not used')
    },
    async getTaskDetail() {
      throw new Error('not used')
    },
    async getCommandDetail() {
      return null
    },
  }
  const app = createApp(createTestConfig(), { searchService })
  const response = await app.request(
    'http://localhost/api/search/task_demo_001/commands/cmd_missing',
    {
      headers: {
        'X-Request-Id': 'req_command_missing',
      },
    }
  )
  const body = await response.json()

  expect(response.status).toBe(404)
  expect(body).toEqual({
    code: 404,
    message: 'COMMAND_NOT_FOUND',
    requestId: 'req_command_missing',
  })
})

test('GET /api/search/:taskId/final-answer returns a final answer summary', async () => {
  const searchService = {
    async createTask() {
      throw new Error('not used')
    },
    async getTask() {
      throw new Error('not used')
    },
    async getTaskDetail() {
      throw new Error('not used')
    },
    async getFinalAnswer(taskId) {
      expect(taskId).toBe('task_demo_001')

      return {
        taskId,
        status: 'completed',
        summary: '已完成调研并生成最终回答：AI 视频生成工具。',
        highlights: [
          {
            title: 'Runway',
            summary: 'Runway is a core video generation tool.',
            url: 'https://smart-search.local/data/tasks/task_demo_001/wiki/runway.md',
          },
        ],
        metrics: {
          itemCount: 3,
          errorCount: 0,
          wikiPageCount: 4,
          satisfactionScore: 0.9,
          coverageScore: 0.8,
        },
        links: [
          {
            label: '打开 Wiki 总览',
            url: 'https://smart-search.local/data/tasks/task_demo_001/wiki/index.md',
          },
        ],
      }
    },
  }
  const app = createApp(createTestConfig(), { searchService })
  const response = await app.request('http://localhost/api/search/task_demo_001/final-answer', {
    headers: {
      'X-Request-Id': 'req_final_answer',
    },
  })
  const body = await response.json()

  expect(response.status).toBe(200)
  expect(body).toEqual({
    taskId: 'task_demo_001',
    status: 'completed',
    summary: '已完成调研并生成最终回答：AI 视频生成工具。',
    highlights: [
      {
        title: 'Runway',
        summary: 'Runway is a core video generation tool.',
        url: 'https://smart-search.local/data/tasks/task_demo_001/wiki/runway.md',
      },
    ],
    metrics: {
      itemCount: 3,
      errorCount: 0,
      wikiPageCount: 4,
      satisfactionScore: 0.9,
      coverageScore: 0.8,
    },
    links: [
      {
        label: '打开 Wiki 总览',
        url: 'https://smart-search.local/data/tasks/task_demo_001/wiki/index.md',
      },
    ],
    requestId: 'req_final_answer',
  })
})
