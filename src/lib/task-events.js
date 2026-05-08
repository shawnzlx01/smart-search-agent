import { appendFile, mkdir, readFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'

function createDefaultEventId() {
  return `evt_${crypto.randomUUID().slice(0, 8)}`
}

function resolveTaskEventPath(dataDir, taskId) {
  const tasksRoot = resolve(dataDir, 'tasks')
  const eventPath = resolve(tasksRoot, taskId, 'events.jsonl')

  if (!eventPath.startsWith(`${tasksRoot}/`)) {
    throw new Error('TASK_EVENT_PATH_INVALID')
  }

  return eventPath
}

function parseEventLines(text) {
  return text
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line))
}

export function createTaskEventHub({
  dataDir,
  now = () => new Date().toISOString(),
  generateEventId = createDefaultEventId,
} = {}) {
  if (!dataDir) {
    throw new Error('TASK_EVENT_DATA_DIR_REQUIRED')
  }

  const subscribersByTaskId = new Map()
  const publishQueuesByTaskId = new Map()
  const lastSequenceByTaskId = new Map()

  async function listEvents(taskId, options = {}) {
    const eventPath = resolveTaskEventPath(dataDir, taskId)
    const afterSequence = Number.parseInt(options.afterSequence ?? '', 10)

    try {
      const events = parseEventLines(await readFile(eventPath, 'utf8'))

      if (!Number.isInteger(afterSequence) || afterSequence < 0) {
        return events
      }

      return events.filter((event) => Number.isInteger(event?.sequence) && event.sequence > afterSequence)
    } catch (error) {
      if (error.code === 'ENOENT') {
        return []
      }

      throw error
    }
  }

  async function getNextSequence(taskId) {
    const cachedSequence = lastSequenceByTaskId.get(taskId)

    if (Number.isInteger(cachedSequence)) {
      return cachedSequence + 1
    }

    const events = await listEvents(taskId)
    const lastEvent = events.at(-1)
    const lastSequence = Number.isInteger(lastEvent?.sequence) ? lastEvent.sequence : 0

    return lastSequence + 1
  }

  function notifySubscribers(taskId, event) {
    const subscribers = subscribersByTaskId.get(taskId)

    if (!subscribers) {
      return
    }

    for (const subscriber of [...subscribers]) {
      subscriber(event)
    }
  }

  function publish(taskId, type, payload = {}) {
    const previousQueue = publishQueuesByTaskId.get(taskId) ?? Promise.resolve()
    const nextQueue = previousQueue.then(async () => {
      const sequence = await getNextSequence(taskId)
      const event = {
        eventId: generateEventId(),
        sequence,
        taskId,
        type,
        createdAt: now(),
        payload,
      }
      const eventPath = resolveTaskEventPath(dataDir, taskId)

      await mkdir(dirname(eventPath), { recursive: true })
      await appendFile(eventPath, `${JSON.stringify(event)}\n`)
      lastSequenceByTaskId.set(taskId, sequence)
      notifySubscribers(taskId, event)

      return event
    })

    publishQueuesByTaskId.set(
      taskId,
      nextQueue.catch(() => {})
    )

    return nextQueue
  }

  function subscribe(taskId, subscriber) {
    const subscribers = subscribersByTaskId.get(taskId) ?? new Set()

    subscribers.add(subscriber)
    subscribersByTaskId.set(taskId, subscribers)

    return () => {
      subscribers.delete(subscriber)

      if (subscribers.size === 0) {
        subscribersByTaskId.delete(taskId)
      }
    }
  }

  return {
    listEvents,
    publish,
    subscribe,
  }
}
