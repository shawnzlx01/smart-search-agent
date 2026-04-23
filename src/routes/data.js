import { lstat } from 'node:fs/promises'
import { resolve } from 'node:path'
import { Hono } from 'hono'

function getContentType(path) {
  if (path.endsWith('.md')) {
    return 'text/markdown; charset=utf-8'
  }

  if (path.endsWith('.json')) {
    return 'application/json; charset=utf-8'
  }

  return 'application/octet-stream'
}

function decodeRelativePath(pathname, prefix) {
  const encodedPath = pathname.slice(prefix.length)

  if (!encodedPath) {
    return null
  }

  try {
    return encodedPath
      .split('/')
      .filter(Boolean)
      .map((segment) => decodeURIComponent(segment))
      .join('/')
  } catch {
    return null
  }
}

export function createDataRouter({ dataDir }) {
  const app = new Hono()
  const tasksRoot = resolve(dataDir ?? 'data', 'tasks')
  const routePrefix = '/tasks/'

  app.get('/tasks/*', async (context) => {
    const pathname = new URL(context.req.url).pathname
    const relativePath = decodeRelativePath(pathname, '/data/tasks/')

    if (!relativePath) {
      return context.json({ code: 404, message: 'ARTIFACT_NOT_FOUND' }, 404)
    }

    const absolutePath = resolve(tasksRoot, relativePath)

    if (!absolutePath.startsWith(`${tasksRoot}/`) && absolutePath !== tasksRoot) {
      return context.json({ code: 404, message: 'ARTIFACT_NOT_FOUND' }, 404)
    }

    try {
      const stats = await lstat(absolutePath)

      if (!stats.isFile()) {
        return context.json({ code: 404, message: 'ARTIFACT_NOT_FOUND' }, 404)
      }

      return new Response(Bun.file(absolutePath), {
        headers: {
          'Content-Type': getContentType(absolutePath),
        },
      })
    } catch (error) {
      if (error?.code === 'ENOENT') {
        return context.json({ code: 404, message: 'ARTIFACT_NOT_FOUND' }, 404)
      }

      throw error
    }
  })

  return app
}
