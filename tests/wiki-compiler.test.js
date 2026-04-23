import { expect, test } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createWikiCompiler } from '../src/lib/wiki-compiler.js'

test('wiki compiler logs command context and command output previews on failure', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'smart-search-agent-wiki-test-'))
  const logs = []
  const wikiCompiler = createWikiCompiler({
    cliCommand: ['llmwiki-test'],
    createWorkspace: () => workspace,
    cleanup: false,
    logger: (entry) => logs.push(entry),
    runCommand: async () => ({
      exitCode: 124,
      timedOut: true,
      durationMs: 180005,
      stdout: 'extracting concepts from sources\nstill working',
      stderr: 'model request still pending',
    }),
  })
  let error = null

  try {
    await wikiCompiler.compile({
      items: [
        {
          itemId: 'item_001',
          source: 'youtube',
          sourceKey: 'youtube.search',
          contentType: 'video',
          title: 'AI chip video',
          url: 'https://youtube.com/watch?v=demo',
          author: 'Demo',
          publishedAt: '2026-04-23',
          transcript: 'Long transcript content',
          articleContent: null,
          snippet: null,
          detailStatus: 'succeeded',
        },
      ],
    })
  } catch (caught) {
    error = caught
  } finally {
    await rm(workspace, { recursive: true, force: true })
  }

  expect(error).toBeTruthy()
  expect(error.code).toBe('LLM_WIKI_COMPILE_COMMAND_FAILED')
  expect(error.message).toContain('model request still pending')
  expect(logs).toEqual([
    expect.objectContaining({
      level: 'info',
      message: 'wiki_compile_started',
      itemCount: 1,
      commandArgs: ['llmwiki-test', 'compile'],
      timeoutMs: 180000,
    }),
    expect.objectContaining({
      level: 'error',
      message: 'wiki_compile_command_completed',
      exitCode: 124,
      timedOut: true,
      durationMs: 180005,
      stdoutPreview: 'extracting concepts from sources\nstill working',
      stderrPreview: 'model request still pending',
    }),
  ])
})
