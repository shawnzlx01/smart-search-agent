import { Hono } from 'hono'
import searchController from '../controller/search'
export function createApiRouter() {
  const app = new Hono()
  app.get('/search', searchController.searchHandle)
  return app
}
