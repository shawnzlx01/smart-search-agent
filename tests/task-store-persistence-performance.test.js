import { expect, mock, test } from 'bun:test'
import { mkdir, mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

test('task store writes same-source item markdown concurrently', async () => {
  let activeWrites = 0
  let maxActiveWrites = 0

  mock.module('node:fs/promises', () => ({
    mkdir,
    mkdtemp,
    readFile,
    readdir,
    rm,
    writeFile: async (path, value) => {
      activeWrites += 1
      maxActiveWrites = Math.max(maxActiveWrites, activeWrites)

      try {
        await delay(20)
        return Bun.write(path, value)
      } finally {
        activeWrites -= 1
      }
    },
  }))

  const { createTaskStore } = await import(
    `../src/lib/task-store.js?slow-write-test=${crypto.randomUUID()}`
  )
  const dataDir = await mkdtemp(join(tmpdir(), 'smart-search-agent-task-store-slow-write-'))

  try {
    const taskStore = createTaskStore({
      dataDir,
      generateTaskId: () => 'task_slow_write',
    })
    const task = await taskStore.createTask({
      query: 'AI Agent 落盘性能',
      requestId: 'req_slow_write',
    })
    const items = Array.from({ length: 8 }, (_, index) => ({
      itemId: `item_${index}`,
      taskId: task.taskId,
      source: '36kr',
      sourceKey: '36kr.search',
      contentType: 'article',
      title: `AI Agent 落盘性能 ${index}`,
      url: `https://example.com/agent-persistence-${index}`,
      detailStatus: 'succeeded',
      articleContent: 'AI Agent 搜索产品 市场动态 正文内容 '.repeat(10),
    }))

    activeWrites = 0
    maxActiveWrites = 0

    await taskStore.writeItems(task.taskId, items)

    expect(maxActiveWrites).toBeGreaterThan(1)
  } finally {
    mock.restore()
    await rm(dataDir, { recursive: true, force: true })
  }
})
