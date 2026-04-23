import { expect, test } from 'bun:test'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createApp } from '../src/app.js'

async function withTempDir(run) {
  const dir = await mkdtemp(join(tmpdir(), 'smart-search-agent-data-route-'))

  try {
    await run(dir)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

function createTestConfig(dataDir) {
  return {
    corsOrigin: '*',
    nodeEnv: 'test',
    dataDir,
    publicBaseUrl: 'https://smart-search.local',
  }
}

function createStubSearchService() {
  return {
    async createTask() {
      throw new Error('not used')
    },
    async getTask() {
      throw new Error('not used')
    },
    async getTaskDetail() {
      throw new Error('not used')
    },
  }
}

test('GET /data/tasks/* serves task artifact files', async () => {
  await withTempDir(async (dataDir) => {
    const filePath = join(dataDir, 'tasks', 'task_demo_001', 'wiki', 'index.md')

    await mkdir(join(dataDir, 'tasks', 'task_demo_001', 'wiki'), { recursive: true })
    await writeFile(filePath, '# Demo Wiki\n')

    const app = createApp(createTestConfig(dataDir), {
      searchService: createStubSearchService(),
    })
    const response = await app.request('http://localhost/data/tasks/task_demo_001/wiki/index.md')
    const body = await response.text()

    expect(response.status).toBe(200)
    expect(body).toBe('# Demo Wiki\n')
    expect(response.headers.get('content-type')).toContain('text/markdown')
  })
})

test('GET /data/tasks/* rejects traversal outside task artifacts', async () => {
  await withTempDir(async (dataDir) => {
    const app = createApp(createTestConfig(dataDir), {
      searchService: createStubSearchService(),
    })
    const response = await app.request('http://localhost/data/tasks/%2E%2E/%2E%2E/package.json')

    expect(response.status).toBe(404)
  })
})
