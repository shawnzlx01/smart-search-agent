import { Hono } from 'hono'
import { upgradeWebSocket } from 'hono/bun'
import { createSearchController } from '../controller/search.js'

function sendJson(ws, message) {
  ws.send(JSON.stringify(message))
}

export function createApiRouter({ searchService, taskEvents = null }) {
  const app = new Hono()
  const searchController = createSearchController({ searchService })
  app.post('/search', searchController.createTask)
  app.get(
    '/search/:taskId/events',
    upgradeWebSocket((context) => {
      const taskId = context.req.param('taskId')
      let unsubscribe = null

      return {
        async onOpen(_, ws) {
          const task = await searchService.getTaskDetail(taskId)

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
              sendJson(ws, {
                type: 'event',
                taskId,
                payload: event,
              })
            })
          }

          sendJson(ws, {
            type: 'snapshot',
            taskId,
            payload: task,
          })

          if (typeof taskEvents?.listEvents === 'function') {
            const events = await taskEvents.listEvents(taskId)

            for (const event of events) {
              sendJson(ws, {
                type: 'event',
                taskId,
                payload: event,
              })
            }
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
  app.get('/search/:taskId', searchController.getTask)
  app.get('/search/:taskId/detail', searchController.getTaskDetail)

  return app
}
