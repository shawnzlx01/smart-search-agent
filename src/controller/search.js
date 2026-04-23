export function createSearchController({ searchService }) {
  async function createTask(context) {
    const requestId = context.get('requestId') ?? null
    const body = await context.req.json().catch(() => null)
    const query = typeof body?.query === 'string' ? body.query.trim() : ''

    if (!query) {
      return context.json({ code: 400, message: 'INVALID_QUERY', requestId }, 400)
    }

    const task = await searchService.createTask({ query, requestId })

    return context.json(
      {
        taskId: task.taskId,
        status: task.status,
        pollUrl: task.pollUrl,
        requestId,
      },
      202
    )
  }

  async function getTask(context) {
    const requestId = context.get('requestId') ?? null
    const taskId = context.req.param('taskId')
    const task = await searchService.getTask(taskId)

    if (!task) {
      return context.json({ code: 404, message: 'TASK_NOT_FOUND', requestId }, 404)
    }

    return context.json(
      {
        ...task,
        requestId,
      },
      200
    )
  }

  async function getTaskDetail(context) {
    const requestId = context.get('requestId') ?? null
    const taskId = context.req.param('taskId')
    const task = await searchService.getTaskDetail(taskId)

    if (!task) {
      return context.json({ code: 404, message: 'TASK_NOT_FOUND', requestId }, 404)
    }

    return context.json(
      {
        ...task,
        requestId,
      },
      200
    )
  }

  return {
    createTask,
    getTask,
    getTaskDetail,
  }
}
