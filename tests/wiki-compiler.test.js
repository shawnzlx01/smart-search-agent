import { expect, test } from 'bun:test'
import { access, mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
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
      selectedItemCount: 1,
      totalItemCount: 1,
      skippedItemCount: 0,
      commandArgs: ['llmwiki-test', 'compile'],
      commandSource: 'configured',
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

test('wiki compiler prefers a local llmwiki binary and logs truncation stats', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'smart-search-agent-wiki-test-'))
  const cwd = await mkdtemp(join(tmpdir(), 'smart-search-agent-wiki-cwd-'))
  const logs = []

  try {
    await Bun.write(join(cwd, 'node_modules', '.bin', 'llmwiki'), '#!/bin/sh\n')
    const wikiCompiler = createWikiCompiler({
      cwd,
      createWorkspace: () => workspace,
      cleanup: false,
      maxSourceChars: 10,
      logger: (entry) => logs.push(entry),
      runCommand: async ({ cwd: commandCwd, commandArgs }) => {
        await Bun.write(join(commandCwd, 'wiki', 'index.md'), '# Index\n')
        return {
          exitCode: 0,
          timedOut: false,
          durationMs: 25,
          stdout: commandArgs.join(' '),
          stderr: '',
        }
      },
    })

    const result = await wikiCompiler.compile({
      items: [
        {
          itemId: 'item_001',
          source: '36kr',
          sourceKey: '36kr.search',
          contentType: 'article',
          title: 'AI chip article',
          url: 'https://36kr.com/p/demo',
          author: 'Demo',
          publishedAt: '2026-04-23',
          transcript: null,
          articleContent: '0123456789abcdef',
          snippet: null,
          detailStatus: 'succeeded',
        },
      ],
      selectionSummary: {
        totalItemCount: 3,
        selectedItemCount: 1,
        skippedItemCount: 2,
        selectedSources: ['36kr'],
      },
    })

    const writtenSource = await readFile(join(workspace, 'sources', '36kr-AI chip article.md'), 'utf8')

    expect(result.pages).toEqual([
      expect.objectContaining({
        relativePath: 'index.md',
      }),
    ])
    expect(writtenSource).toContain('0123456789')
    expect(writtenSource).not.toContain('abcdef')
    expect(logs).toEqual([
      expect.objectContaining({
        message: 'wiki_compile_started',
        commandSource: 'local_bin',
        selectedItemCount: 1,
        totalItemCount: 3,
        skippedItemCount: 2,
        selectedSources: ['36kr'],
        contentTruncatedCount: 1,
      }),
      expect.objectContaining({
        message: 'wiki_compile_command_completed',
        commandSource: 'local_bin',
        contentTruncatedCount: 1,
      }),
    ])
    await access(join(cwd, 'node_modules', '.bin', 'llmwiki'))
  } finally {
    await rm(workspace, { recursive: true, force: true })
    await rm(cwd, { recursive: true, force: true })
  }
})

test('wiki compiler truncates long Chinese source filenames to 64 characters', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'smart-search-agent-wiki-test-'))
  const title = '中'.repeat(80)
  const expectedFileName = `weibo-${'中'.repeat(64)}.md`

  try {
    const wikiCompiler = createWikiCompiler({
      createWorkspace: () => workspace,
      cleanup: false,
      logger: () => {},
      runCommand: async ({ cwd }) => {
        await Bun.write(join(cwd, 'wiki', 'index.md'), '# Index\n')
        return {
          exitCode: 0,
          timedOut: false,
          durationMs: 25,
          stdout: '',
          stderr: '',
        }
      },
    })

    await wikiCompiler.compile({
      items: [
        {
          itemId: 'item_001',
          source: 'weibo',
          sourceKey: 'weibo.search',
          contentType: 'post',
          title,
          url: 'https://weibo.com/demo',
          author: 'Demo',
          publishedAt: '2026-04-23',
          transcript: null,
          articleContent: '正文内容',
          snippet: null,
          detailStatus: 'succeeded',
        },
      ],
    })

    const files = await readdir(join(workspace, 'sources'))
    const writtenSource = await readFile(join(workspace, 'sources', expectedFileName), 'utf8')

    expect(files).toEqual([expectedFileName])
    expect(writtenSource).toContain(`# ${title}`)
  } finally {
    await rm(workspace, { recursive: true, force: true })
  }
})
