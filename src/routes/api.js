import { Hono } from 'hono'
import { upgradeWebSocket } from 'hono/bun'
import { createSearchController } from '../controller/search.js'

function sendJson(ws, message) {
  ws.send(JSON.stringify(message))
}

function parseEventCursor(value) {
  const cursor = Number.parseInt(value ?? '', 10)

  return Number.isInteger(cursor) && cursor >= 0 ? cursor : 0
}

export function createApiRouter({ searchService, taskEvents = null }) {
  const app = new Hono()
  const searchController = createSearchController({ searchService })
  app.post('/search', searchController.createTask)
  app.get('/search/tasks', searchController.listRecentTasks)
  app.get(
    '/search/:taskId/events',
    upgradeWebSocket((context) => {
      const taskId = context.req.param('taskId')
      const afterSequence = parseEventCursor(context.req.query('after'))
      let unsubscribe = null

      return {
        async onOpen(_, ws) {
          const task = await searchService.getTaskDetail(taskId)
          const bufferedEvents = []
          const sentEventIds = new Set()
          let isReplaying = true

          function sendEvent(event) {
            const eventKey = Number.isInteger(event?.sequence)
              ? `seq:${event.sequence}`
              : event?.eventId ?? `${event?.type ?? ''}:${JSON.stringify(event?.payload ?? {})}`

            if (sentEventIds.has(eventKey)) {
              return
            }

            sentEventIds.add(eventKey)
            sendJson(ws, {
              type: 'event',
              taskId,
              payload: event,
            })
          }

          if (!task) {
            sendJson(ws, {
              type: 'error',
              taskId,
              payload: {
                code: 'TASK_NOT_FOUND',
                message: 'TASK_NOT_FOUND',
              },
            })
            ws.close(1008, 'TASK_NOT_FOUND')
            return
          }

          if (typeof taskEvents?.subscribe === 'function') {
            unsubscribe = taskEvents.subscribe(taskId, (event) => {
              if (isReplaying) {
                bufferedEvents.push(event)
                return
              }

              sendEvent(event)
            })
          }

          sendJson(ws, {
            type: 'snapshot',
            taskId,
            payload: task,
          })

          if (typeof taskEvents?.listEvents === 'function') {
            const events = await taskEvents.listEvents(taskId, { afterSequence })

            for (const event of events) {
              sendEvent(event)
            }
          }

          isReplaying = false

          for (const event of bufferedEvents) {
            sendEvent(event)
          }
        },
        onClose() {
          if (typeof unsubscribe === 'function') {
            unsubscribe()
          }
        },
      }
    })
  )
  app.get('/search/:taskId/commands/:commandId', searchController.getCommandDetail)
  app.get('/search/:taskId/final-answer', searchController.getFinalAnswer)
  app.get('/search/:taskId', searchController.getTask)
  app.get('/search/:taskId/detail', searchController.getTaskDetail)

  return app
}
