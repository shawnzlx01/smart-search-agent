import { expect, test } from 'bun:test'
import { buildTranscriptEvents } from '../src/lib/agent-transcript.js'

function collectTranscriptText(events) {
  return events
    .filter((event) => event.type === 'assistant.message.delta')
    .map((event) => event.payload.content)
    .join('')
}

test('agent transcript uses product copy without traceability wording', () => {
  const taskStartedText = collectTranscriptText(buildTranscriptEvents('task.started', {
    query: 'AI 视频生成',
  }))
  const discoveryText = collectTranscriptText(buildTranscriptEvents('node.started', {
    node: 'runDiscovery',
  }))
  const wikiText = collectTranscriptText(buildTranscriptEvents('node.started', {
    node: 'compileWiki',
  }))
  const failText = collectTranscriptText(buildTranscriptEvents('node.started', {
    node: 'failTask',
  }))

  expect(taskStartedText).toBe('我收到问题：「AI 视频生成」。我会先拆解问题，再规划检索、调用工具、校验证据，最后给出完整回答。')
  expect(discoveryText).toBe('现在开始调用搜索工具。我会整理工具输入和输出摘要，作为后续判断依据。')
  expect(wikiText).toBe('证据通过后，我开始把资料整理成 Wiki，并准备输出最终回答。')
  expect(failText).toBe('我正在整理失败原因和已经保留下来的中间结果，方便你继续查看当前任务状态。')

  for (const text of [taskStartedText, discoveryText, wikiText, failText]) {
    expect(text).not.toMatch(/\u53ef\u8ffd\u6eaf|\u8ffd\u6eaf/)
  }
})
