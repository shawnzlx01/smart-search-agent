import { Hono } from 'hono'
import { createSearchController } from '../controller/search.js'

export function createApiRouter({ searchService }) {
  const app = new Hono()
  const searchController = createSearchController({ searchService })
  app.post('/search', searchController.createTask)
  app.get('/search/:taskId', searchController.getTask)
  app.get('/search/:taskId/detail', searchController.getTaskDetail)

  return app
}
