import { expect, test } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createTaskEventHub } from '../src/lib/task-events.js'

async function withTempDir(run) {
  const dir = await mkdtemp(join(tmpdir(), 'smart-search-agent-events-'))

  try {
    await run(dir)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

test('task events are sequenced and persisted per task', async () => {
  await withTempDir(async (dataDir) => {
    const hub = createTaskEventHub({
      dataDir,
      now: () => '2026-04-30T10:00:00.000Z',
      generateEventId: () => 'evt_fixed',
    })

    const firstEvent = await hub.publish('task_demo_001', 'node.started', {
      node: 'planner',
    })
    const secondEvent = await hub.publish('task_demo_001', 'command.completed', {
      commandId: 'cmd_001',
      exitCode: 0,
    })
    await hub.publish('task_demo_002', 'node.started', {
      node: 'planner',
    })

    expect(firstEvent).toEqual({
      eventId: 'evt_fixed',
      sequence: 1,
      taskId: 'task_demo_001',
      type: 'node.started',
      createdAt: '2026-04-30T10:00:00.000Z',
      payload: {
        node: 'planner',
      },
    })
    expect(secondEvent.sequence).toBe(2)

    const reloadedHub = createTaskEventHub({ dataDir })
    const events = await reloadedHub.listEvents('task_demo_001')

    expect(events).toEqual([firstEvent, secondEvent])
  })
})

test('task events can be listed after a sequence cursor', async () => {
  await withTempDir(async (dataDir) => {
    const hub = createTaskEventHub({
      dataDir,
      now: () => '2026-04-30T10:02:00.000Z',
      generateEventId: () => 'evt_cursor',
    })

    await hub.publish('task_demo_cursor', 'node.started', { node: 'planner' })
    const secondEvent = await hub.publish('task_demo_cursor', 'command.started', {
      commandId: 'cmd_001',
    })
    const thirdEvent = await hub.publish('task_demo_cursor', 'command.completed', {
      commandId: 'cmd_001',
      status: 'succeeded',
    })

    expect(await hub.listEvents('task_demo_cursor', { afterSequence: 1 })).toEqual([
      secondEvent,
      thirdEvent,
    ])
    expect(await hub.listEvents('task_demo_cursor', { afterSequence: 2 })).toEqual([thirdEvent])
  })
})

test('task event subscribers receive only matching task events until unsubscribed', async () => {
  await withTempDir(async (dataDir) => {
    const hub = createTaskEventHub({
      dataDir,
      now: () => '2026-04-30T10:01:00.000Z',
      generateEventId: () => 'evt_subscriber',
    })
    const receivedEvents = []
    const unsubscribe = hub.subscribe('task_demo_001', (event) => {
      receivedEvents.push(event)
    })

    await hub.publish('task_demo_001', 'progress.updated', {
      phase: 'discovering',
    })
    await hub.publish('task_demo_002', 'progress.updated', {
      phase: 'discovering',
    })
    unsubscribe()
    await hub.publish('task_demo_001', 'progress.updated', {
      phase: 'hydrating',
    })

    expect(receivedEvents).toEqual([
      {
        eventId: 'evt_subscriber',
        sequence: 1,
        taskId: 'task_demo_001',
        type: 'progress.updated',
        createdAt: '2026-04-30T10:01:00.000Z',
        payload: {
          phase: 'discovering',
        },
      },
    ])
  })
})
