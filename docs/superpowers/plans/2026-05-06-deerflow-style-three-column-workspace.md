# DeerFlow Style Three Column Workspace Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Convert the existing static frontend into a lightweight DeerFlow-style three-column workspace with a right-side crawl-data list and full-panel markdown detail view.

**Architecture:** Keep the Bun/Hono backend and the current static frontend. Extract crawl artifact parsing/grouping into a tested browser-compatible module, then update the shell layout, right-panel state, event wiring, and responsive CSS without introducing React or Next.js.

**Tech Stack:** Bun test runner, Hono static serving, browser ES modules, plain DOM APIs, existing WebSocket task event stream.

---

## Requirement Statement

The accepted design is documented in `docs/superpowers/specs/2026-05-06-deerflow-style-three-column-workspace-design.md`.

Required behavior:

- Desktop UI has three columns: left task navigation, center conversation, right crawl data.
- Starting a new task and opening a historical task still use the existing APIs and WebSocket replay.
- Center conversation keeps streaming assistant messages, step cards, tool cards, command output loading, accepted evidence, and final answer rendering.
- Right panel defaults to a crawl-data list built from `task.platforms[*].files`.
- Clicking a markdown crawl-data item replaces the entire right panel with a detail view.
- Detail view shows title, metadata, source link, markdown body, return-to-list button, and retry on load failure.
- Mobile/narrow layouts avoid overlapping text and controls.
- No React/Next migration and no DeerFlow branding copy.

## File Map

- Create: `public/assets/artifacts.js`
  - Pure frontend helpers for artifact grouping, title fallback, markdown parsing, and source URL extraction.
- Create: `tests/frontend-artifacts.test.js`
  - Bun unit tests for artifact grouping and markdown parsing.
- Modify: `public/index.html`
  - Add the third column and right-panel DOM landmarks.
- Modify: `public/assets/app.js`
  - Import artifact helpers.
  - Replace in-chat platform detail rendering with persistent right-panel list/detail state.
  - Reset and repopulate right-panel state for new tasks, history tasks, snapshots, and task completion.
- Modify: `public/assets/app.css`
  - Convert layout to three columns.
  - Style the artifact list, full-panel detail view, loading/error/empty states, and responsive fallbacks.

Before implementation, run `git status --short` and inspect existing diffs for the files above. This repository currently has unrelated work in several files, including the public frontend. Do not revert those changes. Stage only files intentionally changed by the current task.

---

### Task 1: Add Failing Tests For Artifact Helpers

**Files:**
- Create: `tests/frontend-artifacts.test.js`
- Later create: `public/assets/artifacts.js`

- [ ] **Step 1: Write tests for grouping markdown files and parsing detail markdown**

Create `tests/frontend-artifacts.test.js`:

```js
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
```

- [ ] **Step 2: Run the focused test and verify RED**

Run:

```bash
bun test tests/frontend-artifacts.test.js
```

Expected:

```text
error: Cannot find module '../public/assets/artifacts.js'
```

- [ ] **Step 3: Commit the failing test**

Run:

```bash
git add tests/frontend-artifacts.test.js
git commit -m "test artifact detail helpers"
```

Expected:

```text
[feature-front ...] test artifact detail helpers
```

If `git status --short` shows unrelated files, keep them unstaged.

---

### Task 2: Implement Tested Artifact Helpers

**Files:**
- Create: `public/assets/artifacts.js`
- Test: `tests/frontend-artifacts.test.js`

- [ ] **Step 1: Implement `public/assets/artifacts.js`**

Create `public/assets/artifacts.js`:

```js
export function getArtifactTitle(file) {
  const explicitTitle = String(file?.title ?? '').trim()

  if (explicitTitle) {
    return explicitTitle
  }

  const rawName = String(file?.name ?? '').split('/').pop() || ''
  return rawName.replace(/\.md$/i, '').trim() || '未命名证据'
}

export function collectArtifactGroups(platforms) {
  return (Array.isArray(platforms) ? platforms : [])
    .map((platform) => {
      const platformName = platform?.platform || 'unknown'
      const files = (Array.isArray(platform?.files) ? platform.files : [])
        .filter((file) => file?.fileType === 'markdown' && file?.url)
        .map((file) => ({
          ...file,
          platform: platformName,
          title: getArtifactTitle(file),
        }))

      return {
        platform: platformName,
        files,
      }
    })
    .filter((platform) => platform.files.length > 0)
}

export function parseArtifactMarkdown(markdown, fallbackTitle) {
  const normalizedMarkdown = String(markdown ?? '').replace(/\r\n/g, '\n')
  const lines = normalizedMarkdown.split('\n')
  const titleLine = lines.find((line) => /^#\s+/.test(line))
  const contentHeadingIndex = lines.findIndex((line) => /^##\s*内容\s*$/.test(line.trim()))
  const metadata = {}

  for (const line of lines) {
    const match = line.match(/^- ([^:：]+)[:：]\s*(.*)$/)

    if (match) {
      metadata[match[1].trim()] = match[2].trim()
    }
  }

  const bodyLines = contentHeadingIndex >= 0 ? lines.slice(contentHeadingIndex + 1) : lines
  const body = bodyLines.join('\n').trim() || normalizedMarkdown.trim()

  return {
    title: titleLine?.replace(/^#\s+/, '').trim() || fallbackTitle || '未命名证据',
    metadata,
    body,
    raw: normalizedMarkdown,
  }
}

export function getArtifactSourceUrl(detail) {
  const url = String(detail?.metadata?.URL ?? detail?.metadata?.url ?? '').trim()
  return url === '未知' ? '' : url
}
```

- [ ] **Step 2: Run the focused test and verify GREEN**

Run:

```bash
bun test tests/frontend-artifacts.test.js
```

Expected:

```text
4 pass
```

- [ ] **Step 3: Commit artifact helper implementation**

Run:

```bash
git add public/assets/artifacts.js tests/frontend-artifacts.test.js
git commit -m "add artifact detail helpers"
```

Expected:

```text
[feature-front ...] add artifact detail helpers
```

---

### Task 3: Add The Three-Column HTML Landmarks

**Files:**
- Modify: `public/index.html`

- [ ] **Step 1: Add the artifact panel as the third column**

Modify `public/index.html` so the root `<main>` contains left sidebar, center workspace, and the new right panel. Keep existing form IDs unchanged.

Use this structure for the new panel after `</section>` for `.chat-workspace` and before `</main>`:

```html
      <aside id="artifactPanel" class="artifact-panel" aria-label="Crawled data">
        <header class="artifact-panel-header">
          <div>
            <p class="eyebrow">Artifacts</p>
            <h2 id="artifactPanelTitle">爬取数据</h2>
          </div>
          <button id="artifactBackButton" class="ghost-button artifact-back-button" type="button" hidden>
            返回列表
          </button>
        </header>

        <section id="artifactContent" class="artifact-content" aria-live="polite">
          <div class="artifact-empty">
            <p class="message-kicker">暂无数据</p>
            <h2>等待爬取结果</h2>
            <p>任务完成后，这里会按平台展示可打开的 markdown 抓取详情。</p>
          </div>
        </section>
      </aside>
```

Also update the assistant welcome copy inside `#messages` to mention the right panel:

```html
                <p>
                  输入调研问题后，中间区域会展示规划、评估、命令执行、有效证据和最终回答。
                  右侧会按平台整理爬取到的 markdown 数据，点击条目可查看完整详情。
                </p>
```

- [ ] **Step 2: Start the app and verify the page still serves**

Run:

```bash
bun run dev
```

Expected:

```text
started server
```

In another terminal, run:

```bash
curl -I http://localhost:3000/
```

Expected:

```text
HTTP/1.1 200 OK
```

Stop the dev server before the next task.

- [ ] **Step 3: Commit the HTML shell**

Run:

```bash
git add public/index.html
git commit -m "add artifact panel shell"
```

Expected:

```text
[feature-front ...] add artifact panel shell
```

---

### Task 4: Wire Artifact Panel State And Detail Loading

**Files:**
- Modify: `public/assets/app.js`
- Uses: `public/assets/artifacts.js`

- [ ] **Step 1: Import artifact helpers and add DOM references**

At the top of `public/assets/app.js`, insert:

```js
import {
  collectArtifactGroups,
  getArtifactSourceUrl,
  getArtifactTitle,
  parseArtifactMarkdown,
} from './artifacts.js'
```

Add these DOM references after the existing top-level query selectors:

```js
const artifactPanelTitle = document.querySelector('#artifactPanelTitle')
const artifactBackButton = document.querySelector('#artifactBackButton')
const artifactContent = document.querySelector('#artifactContent')
```

- [ ] **Step 2: Replace platform-data state with artifact panel state**

In the `state` object, replace:

```js
  platformDataRenderedFor: new Set(),
  platformDetailCache: new Map(),
```

with:

```js
  artifactView: 'list',
  artifactGroups: [],
  selectedArtifact: null,
  artifactDetailCache: new Map(),
  artifactLoadingUrl: null,
  artifactError: null,
```

In `resetRunState`, replace:

```js
  state.platformDataRenderedFor.clear()
  state.platformDetailCache.clear()
```

with:

```js
  resetArtifactPanel()
```

- [ ] **Step 3: Add artifact panel rendering helpers near the old platform-data helpers**

Replace the old `getMarkdownFileTitle`, `collectPlatformEvidence`, `parseMarkdownDetail`,
`renderSourceLink`, `renderPlatformFileDetail`, `renderPlatformFileError`,
`loadPlatformFileDetail`, `createPlatformFileRow`, `addPlatformDataMessage`, and
`schedulePlatformDataMessage` functions with the following functions:

```js
function resetArtifactPanel() {
  state.artifactView = 'list'
  state.artifactGroups = []
  state.selectedArtifact = null
  state.artifactDetailCache.clear()
  state.artifactLoadingUrl = null
  state.artifactError = null
  renderArtifactList()
}

function setArtifactPanelTitle(title, showBack = false) {
  artifactPanelTitle.textContent = title
  artifactBackButton.hidden = !showBack
}

function renderArtifactEmpty(title = '等待爬取结果', body = '任务完成后，这里会按平台展示可打开的 markdown 抓取详情。') {
  setArtifactPanelTitle('爬取数据', false)
  artifactContent.innerHTML = ''

  const empty = createElement('div', 'artifact-empty')
  empty.append(
    createElement('p', 'message-kicker', '暂无数据'),
    createElement('h2', '', title),
    createElement('p', '', body)
  )
  artifactContent.append(empty)
}

function renderArtifactList() {
  state.artifactView = 'list'
  state.selectedArtifact = null
  state.artifactError = null

  const itemCount = state.artifactGroups.reduce((total, group) => total + group.files.length, 0)

  if (itemCount === 0) {
    renderArtifactEmpty()
    return
  }

  setArtifactPanelTitle(`爬取数据 · ${itemCount} 条`, false)
  artifactContent.innerHTML = ''

  const list = createElement('div', 'artifact-list')

  for (const group of state.artifactGroups) {
    const groupEl = createElement('section', 'artifact-group')
    const head = createElement('div', 'artifact-group-head')

    head.append(
      createElement('h3', '', group.platform),
      createElement('span', 'mini-badge completed', `${group.files.length} 条`)
    )

    const rows = createElement('div', 'artifact-file-list')

    for (const file of group.files) {
      rows.append(createArtifactListButton(file))
    }

    groupEl.append(head, rows)
    list.append(groupEl)
  }

  artifactContent.append(list)
}

function createArtifactListButton(file) {
  const button = createElement('button', 'artifact-list-item', '')
  const title = createElement('span', 'artifact-list-title', getArtifactTitle(file))
  const meta = createElement('span', 'artifact-list-meta', `${file.platform || 'unknown'} · markdown`)

  button.type = 'button'
  button.append(title, meta)
  button.addEventListener('click', () => {
    openArtifactDetail(file)
  })

  return button
}

function updateArtifactPanelFromTask(task) {
  if (!task?.taskId || task.taskId !== state.taskId) {
    return
  }

  state.artifactGroups = collectArtifactGroups(task.platforms)

  if (state.artifactView === 'detail' && state.selectedArtifact) {
    return
  }

  renderArtifactList()
}

function renderArtifactDetail(detail, file) {
  const sourceUrl = getArtifactSourceUrl(detail)

  state.artifactView = 'detail'
  setArtifactPanelTitle('爬取详情', true)
  artifactContent.innerHTML = ''

  const wrap = createElement('article', 'artifact-detail')
  wrap.append(createElement('p', 'message-kicker', file.platform || 'markdown'))
  wrap.append(createElement('h2', '', detail.title || getArtifactTitle(file)))

  appendKeyValues(wrap, [
    ['平台', detail.metadata['平台'] || file.platform],
    ['类型', detail.metadata['类型'] || file.fileType],
    ['作者', detail.metadata['作者']],
    ['发布时间', detail.metadata['发布时间']],
    ['详情状态', detail.metadata['详情状态']],
    ['URL', sourceUrl],
  ])

  if (sourceUrl) {
    const link = createElement('a', 'source-link', '打开来源')

    link.href = sourceUrl
    link.target = '_blank'
    link.rel = 'noreferrer'
    wrap.append(link)
  }

  const body = createElement('pre', 'artifact-detail-body', detail.body || detail.raw || '暂无详情内容。')
  wrap.append(body)
  artifactContent.append(wrap)
}

function renderArtifactLoading(file) {
  state.artifactView = 'detail'
  setArtifactPanelTitle('爬取详情', true)
  artifactContent.innerHTML = ''

  const loading = createElement('div', 'artifact-empty')
  loading.append(
    createElement('p', 'message-kicker', file.platform || 'markdown'),
    createElement('h2', '', getArtifactTitle(file)),
    createElement('p', '', '正在加载爬取详情...')
  )
  artifactContent.append(loading)
}

function renderArtifactError(file, error) {
  state.artifactView = 'detail'
  state.artifactError = error
  setArtifactPanelTitle('爬取详情', true)
  artifactContent.innerHTML = ''

  const wrap = createElement('div', 'artifact-empty failed')
  const retryButton = createElement('button', 'text-button', '重试加载详情')

  retryButton.type = 'button'
  retryButton.addEventListener('click', () => openArtifactDetail(file, { force: true }))
  wrap.append(
    createElement('p', 'message-kicker', '加载失败'),
    createElement('h2', '', getArtifactTitle(file)),
    createElement('p', '', `详情加载失败：${error?.message || '稍后重试'}`),
    retryButton
  )
  artifactContent.append(wrap)
}

async function openArtifactDetail(file, { force = false } = {}) {
  if (!file?.url) {
    return
  }

  state.selectedArtifact = file
  state.artifactLoadingUrl = file.url
  renderArtifactLoading(file)

  if (!force && state.artifactDetailCache.has(file.url)) {
    state.artifactLoadingUrl = null
    renderArtifactDetail(state.artifactDetailCache.get(file.url), file)
    return
  }

  try {
    const response = await fetch(file.url)

    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`)
    }

    const detail = parseArtifactMarkdown(await response.text(), getArtifactTitle(file))

    state.artifactDetailCache.set(file.url, detail)
    state.artifactLoadingUrl = null
    renderArtifactDetail(detail, file)
  } catch (error) {
    state.artifactLoadingUrl = null
    renderArtifactError(file, error)
  }
}
```

- [ ] **Step 4: Wire task snapshots and completion events to the right panel**

In `applySnapshot(task)`, after metrics are updated, add:

```js
  updateArtifactPanelFromTask(task)
```

In `applyTaskEvent(event)`, replace the `wiki.completed` branch body with:

```js
    addMessage(
      'assistant',
      createAssistantContent({
        kicker: '报告生成',
        title: 'Wiki 报告已生成',
        body: `生成 ${payload.pageCount || 0} 个页面，最终回答会在任务结束后返回。右侧会同步展示可查看的爬取数据。`,
        status: 'completed',
      }),
      { compact: true }
    )
    fetchTaskDetail()
    return
```

In the `task.completed` and `task.failed` branch, keep `fetchTaskDetail()` so the panel refreshes from the snapshot. Remove any call to `schedulePlatformDataMessage(task)`.

In `applyLegacySideEffects(event, payload)`, keep the existing `fetchTaskDetail()` calls for `wiki.completed`, `task.completed`, and `task.failed`.

- [ ] **Step 5: Wire the back button and initial empty state**

Near the existing event listener setup, add:

```js
artifactBackButton.addEventListener('click', () => {
  renderArtifactList()
})

renderArtifactList()
```

- [ ] **Step 6: Run unit tests and a syntax smoke check**

Run:

```bash
bun test tests/frontend-artifacts.test.js
bun test tests/search-events-route.test.js tests/search-api.test.js
```

Expected:

```text
pass
```

- [ ] **Step 7: Commit artifact panel behavior**

Run:

```bash
git add public/assets/app.js public/assets/artifacts.js tests/frontend-artifacts.test.js
git commit -m "wire artifact detail panel"
```

Expected:

```text
[feature-front ...] wire artifact detail panel
```

---

### Task 5: Style The Three-Column Workspace

**Files:**
- Modify: `public/assets/app.css`

- [ ] **Step 1: Replace the shell grid with three columns**

Update the top-level layout rules in `public/assets/app.css`:

```css
.app-shell {
  display: grid;
  grid-template-columns: 260px minmax(460px, 1fr) minmax(340px, 400px);
  gap: 12px;
  width: min(1600px, 100vw);
  height: 100vh;
  margin: 0 auto;
  padding: 12px;
}

.task-sidebar,
.chat-workspace,
.artifact-panel {
  min-height: 0;
  border: 1px solid #ddd9cf;
  border-radius: 8px;
  background: #fffdf8;
}
```

- [ ] **Step 2: Add right-panel and detail styles**

Append these rules near the existing platform-data styles:

```css
.artifact-panel {
  display: grid;
  grid-template-rows: auto minmax(0, 1fr);
  overflow: hidden;
  background: #fbfaf7;
}

.artifact-panel-header {
  display: flex;
  min-height: 64px;
  gap: 12px;
  align-items: center;
  justify-content: space-between;
  padding: 12px 14px;
  border-bottom: 1px solid #e1ded5;
  background: rgb(251 250 247 / 92%);
}

.artifact-panel-header h2 {
  margin-bottom: 0;
  font-size: 16px;
}

.artifact-back-button {
  flex: 0 0 auto;
}

.artifact-content {
  min-height: 0;
  overflow-y: auto;
  padding: 14px;
}

.artifact-empty {
  display: grid;
  gap: 8px;
  min-height: 220px;
  align-content: center;
  padding: 16px;
  border: 1px dashed #d8d3c7;
  border-radius: 8px;
  background: #f7f6f1;
}

.artifact-empty.failed {
  border-color: #e6b2a8;
  background: #fff7f5;
}

.artifact-list,
.artifact-group,
.artifact-file-list,
.artifact-detail {
  display: grid;
  gap: 10px;
}

.artifact-group {
  padding-bottom: 12px;
  border-bottom: 1px solid #ebe7dd;
}

.artifact-group:last-child {
  border-bottom: 0;
}

.artifact-group-head {
  display: flex;
  gap: 8px;
  align-items: center;
  justify-content: space-between;
}

.artifact-group-head h3 {
  margin-bottom: 0;
}

.artifact-list-item {
  display: grid;
  width: 100%;
  min-width: 0;
  gap: 4px;
  padding: 10px 11px;
  border: 1px solid #ddd8ce;
  border-radius: 8px;
  background: #fffdf8;
  color: #25231f;
  text-align: left;
}

.artifact-list-item:hover,
.artifact-list-item:focus-visible {
  border-color: #95c4c9;
  color: #0d6f7c;
  outline: 0;
}

.artifact-list-title,
.artifact-list-meta {
  min-width: 0;
  overflow-wrap: anywhere;
}

.artifact-list-title {
  font-size: 13px;
  font-weight: 800;
}

.artifact-list-meta {
  color: #77736a;
  font-size: 12px;
  font-weight: 700;
}

.artifact-detail h2 {
  margin-bottom: 0;
}

.artifact-detail-body {
  max-height: none;
  min-height: 280px;
}
```

- [ ] **Step 3: Remove obsolete in-chat platform detail styles after behavior is gone**

Delete these selectors only after confirming they are no longer referenced by `public/assets/app.js`:

```css
.platform-data
.platform-group
.platform-group-head
.platform-file-list
.platform-data-item-wrap
.platform-data-detail
.platform-data-item
.platform-data-title
.platform-data-meta
.platform-detail-body
```

Keep shared selectors still used elsewhere, such as `.source-link`, `.kv-list`, `.text-button`, and `pre`.

- [ ] **Step 4: Add responsive fallbacks**

Replace the current max-width media rules with:

```css
@media (max-width: 1180px) {
  body {
    overflow: auto;
  }

  .app-shell {
    grid-template-columns: 240px minmax(0, 1fr);
    grid-template-rows: minmax(520px, 1fr) minmax(360px, auto);
    height: auto;
    min-height: 100vh;
  }

  .artifact-panel {
    grid-column: 1 / -1;
    min-height: 420px;
  }
}

@media (max-width: 820px) {
  .app-shell {
    grid-template-columns: 1fr;
    grid-template-rows: auto minmax(520px, auto) minmax(360px, auto);
    padding: 8px;
  }

  .task-sidebar {
    overflow: visible;
  }

  .chat-workspace,
  .artifact-panel {
    min-height: 420px;
  }

  .recent-section {
    flex: initial;
  }

  .recent-panel {
    max-height: 220px;
  }
}

@media (max-width: 640px) {
  .app-shell {
    gap: 8px;
  }

  .task-sidebar,
  .chat-workspace,
  .artifact-panel {
    border-radius: 8px;
  }

  .workspace-header,
  .artifact-panel-header {
    flex-direction: column;
    align-items: stretch;
    min-height: 0;
  }

  .topbar-status {
    display: grid;
    grid-template-columns: 1fr 1fr;
  }

  .messages {
    padding: 16px 14px;
  }

  .message,
  .message.user-message {
    grid-template-columns: 32px minmax(0, 1fr);
    justify-content: stretch;
  }

  .message.user-message .avatar {
    grid-column: 1;
  }

  .message.user-message .bubble {
    grid-column: 2;
    justify-self: stretch;
  }

  .avatar {
    width: 32px;
    height: 32px;
  }

  .bubble {
    padding: 13px;
  }

  .kv-list {
    grid-template-columns: 1fr;
  }

  .composer {
    flex-direction: column;
  }
}
```

- [ ] **Step 5: Run CSS reference checks**

Run:

```bash
rg -n "platform-data|platform-group|platform-file-list|platform-detail-body" public/assets
rg -n "artifact-panel|artifact-list-item|artifact-detail-body" public/assets public/index.html
```

Expected:

```text
No platform-* matches remain for removed selectors.
artifact-* matches appear in index.html, app.js, and app.css.
```

- [ ] **Step 6: Commit layout styles**

Run:

```bash
git add public/assets/app.css
git commit -m "style three column workspace"
```

Expected:

```text
[feature-front ...] style three column workspace
```

---

### Task 6: Verify End-To-End UI Behavior

**Files:**
- Modify only if verification finds defects in:
  - `public/index.html`
  - `public/assets/app.js`
  - `public/assets/app.css`
  - `public/assets/artifacts.js`

- [ ] **Step 1: Run the full automated test suite**

Run:

```bash
bun test
```

Expected:

```text
pass
```

- [ ] **Step 2: Start the local dev server**

Run:

```bash
bun run dev
```

Expected:

```text
started server
```

Keep this session running until manual verification is complete.

- [ ] **Step 3: Verify API paths with curl**

Run:

```bash
curl -s http://localhost:3000/api/search/tasks?limit=5
```

Expected:

```text
JSON response with "tasks" array
```

If a task id is available from the response, run:

```bash
curl -s http://localhost:3000/api/search/<taskId>/detail
```

Expected:

```text
JSON task detail response with "taskId" and optional "platforms"
```

- [ ] **Step 4: Browser verify the desktop layout**

Open:

```text
http://localhost:3000/
```

Expected visual checks:

- Left sidebar, center conversation, and right artifact panel are visible.
- Right panel starts with the empty crawl-data state before a task has artifacts.
- Center input remains at the bottom of the conversation column.
- No text overlaps in the header, status pills, message list, or artifact panel.

- [ ] **Step 5: Browser verify historical task artifact detail**

Use a recent task with markdown files, or create one through the UI and wait for completion.

Expected interaction:

- Clicking “打开最近任务” shows recent tasks.
- Clicking a task replays or restores the task.
- Right panel shows grouped crawl-data rows after the detail snapshot is loaded.
- Clicking a row changes the right panel title to `爬取详情`.
- The detail view shows a title, metadata, source link when available, and markdown body.
- Clicking `返回列表` restores the grouped row list.
- Clicking a second row opens that row's detail.

- [ ] **Step 6: Browser verify new task flow**

Submit:

```text
调研最近 AI Agent 搜索产品的市场动态
```

Expected interaction:

- A user message appears in the center conversation.
- Status changes from `创建任务` to `实时连接` or polling fallback.
- Streaming assistant/tool/step messages still render.
- When wiki or task completion data is available, the right panel refreshes with crawl-data rows.
- Final answer still appears in the center conversation.

- [ ] **Step 7: Browser verify narrow layouts**

Resize the browser to approximately:

```text
1024x768
390x844
```

Expected visual checks:

- At tablet width, the artifact panel moves below or spans the available grid without covering the conversation.
- At mobile width, the sidebar, conversation, and artifact panel stack vertically.
- Input controls, return button, source links, and long markdown text remain reachable.
- Long URLs and long titles wrap instead of widening the page.

- [ ] **Step 8: Stop the dev server and commit verification fixes**

If verification required code fixes, run the relevant tests again and commit only the files touched by the fixes:

```bash
bun test
git add public/index.html public/assets/app.js public/assets/app.css public/assets/artifacts.js tests/frontend-artifacts.test.js
git commit -m "fix workspace verification issues"
```

Expected when fixes were needed:

```text
[feature-front ...] fix workspace verification issues
```

If no fixes were needed, do not create an empty commit.

---

## Final Verification Checklist

- [ ] `bun test` passes.
- [ ] `bun run dev` starts successfully.
- [ ] `curl /api/search/tasks?limit=5` returns JSON.
- [ ] Desktop page shows three columns.
- [ ] New task flow still streams center conversation output.
- [ ] Historical task flow restores center conversation and right-panel artifact list.
- [ ] Clicking an artifact row replaces the whole right panel with detail.
- [ ] Detail view shows metadata, source link, and markdown body.
- [ ] Detail view returns to the grouped list.
- [ ] Narrow viewport has no overlapping UI or unreachable controls.

## Self-Review Notes

- Spec coverage: The tasks cover the three-column layout, right-panel list/detail replacement, existing API/WebSocket reuse, markdown parsing, error/loading states, and responsive checks.
- Placeholder scan: The plan uses concrete file paths, commands, helper signatures, and code blocks.
- Type consistency: The plan consistently uses `artifactView`, `artifactGroups`, `selectedArtifact`, `artifactDetailCache`, `artifactLoadingUrl`, and `artifactError`.
