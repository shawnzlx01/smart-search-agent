import { expect, test } from 'bun:test'
import { createApp } from '../src/app.js'

function createTestConfig() {
  return {
    corsOrigin: '*',
    nodeEnv: 'test',
  }
}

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
        nodeHistory: [
          {
            node: 'evaluator',
            attempt: 1,
            status: 'timed_out',
          },
        ],
        plannerAttempts: [],
        evaluationAttempts: [
          {
            attempt: 1,
            timedOut: true,
          },
        ],
        discoveryCommands: [],
        detailCommands: [],
        errors: [
          {
            code: 'EVALUATOR_TIMEOUT',
            message: 'Evaluator timed out',
          },
        ],
        itemIndex: [],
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
    nodeHistory: [
      {
        node: 'evaluator',
        attempt: 1,
        status: 'timed_out',
      },
    ],
    plannerAttempts: [],
    evaluationAttempts: [
      {
        attempt: 1,
        timedOut: true,
      },
    ],
    discoveryCommands: [],
    detailCommands: [],
    errors: [
      {
        code: 'EVALUATOR_TIMEOUT',
        message: 'Evaluator timed out',
      },
    ],
    itemIndex: [],
    requestId: 'req_search_detail',
  })
})
