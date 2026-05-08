export function createSearchController({ searchService }) {
  function parseLimit(value) {
    const limit = Number.parseInt(value ?? '', 10)

    if (!Number.isInteger(limit) || limit <= 0) {
      return 5
    }

    return Math.min(limit, 20)
  }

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

  async function listRecentTasks(context) {
    const requestId = context.get('requestId') ?? null
    const limit = parseLimit(context.req.query('limit'))
    const tasks = await searchService.listRecentTasks({ limit })

    return context.json(
      {
        tasks,
        requestId,
      },
      200
    )
  }

  async function getCommandDetail(context) {
    const requestId = context.get('requestId') ?? null
    const taskId = context.req.param('taskId')
    const commandId = context.req.param('commandId')
    const command = await searchService.getCommandDetail(taskId, commandId)

    if (!command) {
      return context.json({ code: 404, message: 'COMMAND_NOT_FOUND', requestId }, 404)
    }

    return context.json(
      {
        ...command,
        requestId,
      },
      200
    )
  }

  async function getFinalAnswer(context) {
    const requestId = context.get('requestId') ?? null
    const taskId = context.req.param('taskId')
    const finalAnswer = await searchService.getFinalAnswer(taskId)

    if (!finalAnswer) {
      return context.json({ code: 404, message: 'TASK_NOT_FOUND', requestId }, 404)
    }

    return context.json(
      {
        ...finalAnswer,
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
    getCommandDetail,
    getFinalAnswer,
    getTask,
    getTaskDetail,
    listRecentTasks,
  }
}
