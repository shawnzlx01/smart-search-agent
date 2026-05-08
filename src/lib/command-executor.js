import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

async function findFirstMarkdownFile(dir) {
  const entries = await readdir(dir, { withFileTypes: true })

  for (const entry of entries) {
    const path = join(dir, entry.name)

    if (entry.isDirectory()) {
      const nestedPath = await findFirstMarkdownFile(path)

      if (nestedPath) {
        return nestedPath
      }

      continue
    }

    if (entry.isFile() && entry.name.endsWith('.md')) {
      return path
    }
  }

  return null
}

function appendOutputDir(argv, outputDir) {
  if (argv.includes('--output')) {
    return argv
  }

  return [...argv, '--output', outputDir]
}

function mergeMarkdownIntoJsonOutput(stdout, markdown) {
  if (!markdown) {
    return stdout
  }

  try {
    const payload = JSON.parse(stdout)

    if (Array.isArray(payload)) {
      const [first, ...rest] = payload

      if (first && typeof first === 'object' && !Array.isArray(first)) {
        return JSON.stringify([{ ...first, markdown }, ...rest], null, 2)
      }

      return stdout
    }

    if (payload && typeof payload === 'object') {
      return JSON.stringify({ ...payload, markdown }, null, 2)
    }

    return stdout
  } catch {
    return stdout
  }
}

function formatExecutionError(error) {
  return error?.message ?? 'Command execution failed'
}

async function readStream(stream, onChunk) {
  if (!stream) {
    return ''
  }

  const reader = stream.getReader()
  const decoder = new TextDecoder()
  let output = ''

  while (true) {
    const { done, value } = await reader.read()

    if (done) {
      break
    }

    const chunk = decoder.decode(value, { stream: true })

    output += chunk

    if (chunk && typeof onChunk === 'function') {
      await onChunk(chunk)
    }
  }

  const tail = decoder.decode()

  if (tail) {
    output += tail

    if (typeof onChunk === 'function') {
      await onChunk(tail)
    }
  }

  return output
}

export function createCommandExecutor({
  timeoutMs = 45000,
} = {}) {
  async function execute(command, stream = {}) {
    const startedAt = Date.now()
    const outputDir = command.captureSavedMarkdown
      ? await mkdtemp(join(tmpdir(), 'smart-search-web-read-'))
      : null
    const argv = outputDir ? appendOutputDir(command.argv, outputDir) : command.argv
    let child

    try {
      child = Bun.spawn(argv, {
        stdout: 'pipe',
        stderr: 'pipe',
      })
    } catch (error) {
      if (outputDir) {
        await rm(outputDir, { recursive: true, force: true })
      }

      return {
        durationMs: Date.now() - startedAt,
        exitCode: 127,
        stdout: '',
        stderr: formatExecutionError(error),
      }
    }

    let didTimeout = false
    const timer = setTimeout(() => {
      didTimeout = true
      child.kill()
    }, command.timeoutMs ?? timeoutMs)
    const [exitCode, commandStdout, stderr] = await Promise.all([
      child.exited,
      readStream(child.stdout, stream.onStdout),
      readStream(child.stderr, stream.onStderr),
    ])

    clearTimeout(timer)

    let capturedMarkdown = null

    if (outputDir) {
      try {
        if (!didTimeout) {
          const markdownPath = await findFirstMarkdownFile(outputDir)
          capturedMarkdown = markdownPath ? await readFile(markdownPath, 'utf8') : null
        }
      } finally {
        await rm(outputDir, { recursive: true, force: true })
      }
    }

    const stdout = mergeMarkdownIntoJsonOutput(commandStdout, capturedMarkdown)

    const result = {
      durationMs: Date.now() - startedAt,
      exitCode: didTimeout ? 124 : exitCode,
      stdout,
      stderr: didTimeout ? 'Command timed out' : stderr,
    }

    if (capturedMarkdown) {
      result.capturedMarkdown = capturedMarkdown
    }

    return result
  }

  return {
    execute,
  }
}
