import { expect, test } from 'bun:test'
import {
  collectArtifactGroups,
  getArtifactTitle,
  getArtifactSourceUrl,
  parseArtifactMarkdown,
} from '../public/assets/artifacts.js'

test('collectArtifactGroups keeps markdown files and attaches platform metadata', () => {
  const groups = collectArtifactGroups([
    {
      platform: 'github',
      files: [
        {
          name: 'github/deer-flow.md',
          fileType: 'markdown',
          url: '/data/tasks/task_demo/github/deer-flow.md',
        },
        {
          name: 'github/raw.json',
          fileType: 'json',
          url: '/data/tasks/task_demo/github/raw.json',
        },
      ],
    },
    {
      platform: 'reddit',
      files: [
        {
          name: 'reddit/agent-market.md',
          fileType: 'markdown',
          url: '/data/tasks/task_demo/reddit/agent-market.md',
        },
      ],
    },
    {
      platform: 'empty',
      files: [],
    },
  ])

  expect(groups).toEqual([
    {
      platform: 'github',
      files: [
        {
          name: 'github/deer-flow.md',
          fileType: 'markdown',
          url: '/data/tasks/task_demo/github/deer-flow.md',
          platform: 'github',
          title: 'deer-flow',
        },
      ],
    },
    {
      platform: 'reddit',
      files: [
        {
          name: 'reddit/agent-market.md',
          fileType: 'markdown',
          url: '/data/tasks/task_demo/reddit/agent-market.md',
          platform: 'reddit',
          title: 'agent-market',
        },
      ],
    },
  ])
})

test('getArtifactTitle falls back to a readable markdown filename', () => {
  expect(getArtifactTitle({ name: 'platform/deer-flow.md' })).toBe('deer-flow')
  expect(getArtifactTitle({ title: 'DeerFlow GitHub 项目', name: 'platform/deer-flow.md' })).toBe(
    'DeerFlow GitHub 项目'
  )
  expect(getArtifactTitle({ name: '' })).toBe('未命名证据')
})

test('parseArtifactMarkdown extracts title metadata body and source url', () => {
  const detail = parseArtifactMarkdown(
    [
      '# DeerFlow GitHub 项目',
      '',
      '- 平台: GitHub',
      '- 类型：repository',
      '- 作者: Bytedance',
      '- 发布时间: 2026-05-01',
      '- URL: https://github.com/bytedance/deer-flow',
      '',
      '## 内容',
      'DeerFlow 是一个研究工作台项目。',
      '它包含 workspace、messages 和 artifacts。',
    ].join('\n'),
    'fallback-title'
  )

  expect(detail).toEqual({
    title: 'DeerFlow GitHub 项目',
    metadata: {
      平台: 'GitHub',
      类型: 'repository',
      作者: 'Bytedance',
      发布时间: '2026-05-01',
      URL: 'https://github.com/bytedance/deer-flow',
    },
    body: 'DeerFlow 是一个研究工作台项目。\n它包含 workspace、messages 和 artifacts。',
    raw: expect.stringContaining('# DeerFlow GitHub 项目'),
  })
  expect(getArtifactSourceUrl(detail)).toBe('https://github.com/bytedance/deer-flow')
})

test('parseArtifactMarkdown falls back when markdown has no standard sections', () => {
  const detail = parseArtifactMarkdown('plain markdown body', 'fallback-title')

  expect(detail).toEqual({
    title: 'fallback-title',
    metadata: {},
    body: 'plain markdown body',
    raw: 'plain markdown body',
  })
  expect(getArtifactSourceUrl(detail)).toBe('')
})

test('parseArtifactMarkdown only parses metadata before content heading', () => {
  const detail = parseArtifactMarkdown(
    '# T\n\n- URL: https://header.example\n\n## 内容\n- URL: https://body.example\n正文',
    'fallback'
  )

  expect(detail.metadata.URL).toBe('https://header.example')
  expect(getArtifactSourceUrl(detail)).toBe('https://header.example')
  expect(detail.body).toBe('- URL: https://body.example\n正文')
})

test('parseArtifactMarkdown preserves empty content sections', () => {
  const detail = parseArtifactMarkdown('# T\n\n## 内容\n', 'fallback')

  expect(detail).toEqual({
    title: 'T',
    metadata: {},
    body: '',
    raw: '# T\n\n## 内容\n',
  })
})
