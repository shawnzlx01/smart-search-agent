import { afterEach, expect, test } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { websocket } from 'hono/bun'
import { createApp } from '../src/app.js'
import { createTaskEventHub } from '../src/lib/task-events.js'

const cleanupCallbacks = []

afterEach(async () => {
  await Promise.all(cleanupCallbacks.splice(0).map((cleanup) => cleanup()))
})

async function withTempDir(run) {
  const dir = await mkdtemp(join(tmpdir(), 'smart-search-agent-events-route-'))

  cleanupCallbacks.push(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  return run(dir)
}

function waitForMessages(messages, count, timeoutMs = 2000) {
  return new Promise((resolve, reject) => {
    const startedAt = Date.now()
    const timer = setInterval(() => {
      if (messages.length >= count) {
        clearInterval(timer)
        resolve(messages)
        return
      }

      if (Date.now() - startedAt > timeoutMs) {
        clearInterval(timer)
        reject(new Error(`Timed out waiting for ${count} websocket messages`))
      }
    }, 20)
  })
}

function createTestConfig(dataDir) {
  return {
    corsOrigin: '*',
    nodeEnv: 'test',
    dataDir,
    publicBaseUrl: 'https://smart-search.local',
  }
}

test('search event websocket sends snapshot, history, and live task events', async () => {
  await withTempDir(async (dataDir) => {
    const taskEvents = createTaskEventHub({
      dataDir,
      now: () => '2026-04-30T10:00:00.000Z',
      generateEventId: () => 'evt_history',
    })
    await taskEvents.publish('task_demo_events', 'node.started', {
      node: 'planner',
    })

    const searchService = {
      async createTask() {
        throw new Error('not used')
      },
      async getTask() {
        throw new Error('not used')
      },
      async getTaskDetail(taskId) {
        expect(taskId).toBe('task_demo_events')
        return {
          taskId,
          query: 'AI Agent 搜索产品',
          status: 'planning',
          progress: {
            phase: 'planning',
            discoveryTotal: 0,
            discoveryDone: 0,
            detailTotal: 0,
            detailDone: 0,
            itemCount: 0,
          },
          items: [],
          wiki: {
            indexUrl: null,
            overviewUrl: null,
            pageCount: 0,
            pages: [],
          },
          platforms: [],
        }
      },
    }
    const app = createApp(createTestConfig(dataDir), { searchService, taskEvents })
    const server = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      fetch(request, server) {
        return app.fetch(request, { server })
      },
      websocket,
    })
    cleanupCallbacks.push(async () => {
      server.stop(true)
    })

    const messages = []
    const socket = new WebSocket(`ws://127.0.0.1:${server.port}/api/search/task_demo_events/events`)
    cleanupCallbacks.push(async () => {
      socket.close()
    })
    socket.addEventListener('message', (event) => {
      messages.push(JSON.parse(event.data))
    })

    await waitForMessages(messages, 2)

    await taskEvents.publish('task_demo_events', 'command.completed', {
      commandId: 'cmd_001',
      status: 'succeeded',
    })

    await waitForMessages(messages, 3)

    expect(messages[0]).toEqual({
      type: 'snapshot',
      taskId: 'task_demo_events',
      payload: expect.objectContaining({
        taskId: 'task_demo_events',
        query: 'AI Agent 搜索产品',
      }),
    })
    expect(messages[1]).toEqual({
      type: 'event',
      taskId: 'task_demo_events',
      payload: expect.objectContaining({
        type: 'node.started',
        payload: {
          node: 'planner',
        },
      }),
    })
    expect(messages[2]).toEqual({
      type: 'event',
      taskId: 'task_demo_events',
      payload: expect.objectContaining({
        type: 'command.completed',
        payload: {
          commandId: 'cmd_001',
          status: 'succeeded',
        },
      }),
    })
  })
})

test('search event websocket replays only events after the requested sequence', async () => {
  await withTempDir(async (dataDir) => {
    const taskEvents = createTaskEventHub({
      dataDir,
      now: () => '2026-04-30T10:03:00.000Z',
      generateEventId: () => 'evt_after',
    })
    await taskEvents.publish('task_after_events', 'node.started', {
      node: 'planner',
    })
    await taskEvents.publish('task_after_events', 'command.completed', {
      commandId: 'cmd_001',
      status: 'succeeded',
    })

    const searchService = {
      async createTask() {
        throw new Error('not used')
      },
      async getTask() {
        throw new Error('not used')
      },
      async getTaskDetail(taskId) {
        return {
          taskId,
          query: 'AI Agent 搜索产品',
          status: 'planning',
          progress: {},
          items: [],
          wiki: {
            indexUrl: null,
            overviewUrl: null,
            pageCount: 0,
            pages: [],
          },
          platforms: [],
        }
      },
    }
    const app = createApp(createTestConfig(dataDir), { searchService, taskEvents })
    const server = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      fetch(request, server) {
        return app.fetch(request, { server })
      },
      websocket,
    })
    cleanupCallbacks.push(async () => {
      server.stop(true)
    })

    const messages = []
    const socket = new WebSocket(`ws://127.0.0.1:${server.port}/api/search/task_after_events/events?after=1`)
    cleanupCallbacks.push(async () => {
      socket.close()
    })
    socket.addEventListener('message', (event) => {
      messages.push(JSON.parse(event.data))
    })

    await waitForMessages(messages, 2)

    expect(messages[0].type).toBe('snapshot')
    expect(messages[1]).toEqual({
      type: 'event',
      taskId: 'task_after_events',
      payload: expect.objectContaining({
        sequence: 2,
        type: 'command.completed',
      }),
    })
    expect(messages.some((message) => message.payload?.sequence === 1)).toBe(false)
  })
})
