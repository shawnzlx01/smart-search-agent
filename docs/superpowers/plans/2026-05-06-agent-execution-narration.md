# Agent Execution Narration Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Present system-run workflow commands as continuous Agent-style execution narration with progress updates.

**Architecture:** Keep the current Bun/Hono workflow and command executor unchanged. Add a browser-compatible narration model that turns `node.*`, `command.*`, and task completion events into user-facing Agent updates, then render those updates as one live execution panel in the existing static frontend.

**Tech Stack:** Bun tests, browser ES modules, existing WebSocket task event stream, plain DOM APIs, CSS.

---

## File Map

- Create: `public/assets/execution-narration.js`
  - Pure helpers for stage labels, command batch progress, and Agent narration text.
- Create: `tests/execution-narration.test.js`
  - Unit tests for progress calculation and narration messages.
- Modify: `public/assets/app.js`
  - Import narration helpers.
  - Maintain one `executionNarration` UI entry per task.
  - Feed node and command events into the narration panel while preserving raw details behind disclosure controls.
- Modify: `public/assets/app.css`
  - Style the Agent narration panel, progress bar, compact timeline rows, and hidden raw command details.

## Task 1: Narration Model Tests

- [ ] Add tests that prove command batches can say total, completed, running, failed, and remaining counts.
- [ ] Add tests that prove stage start and completion text reads like Agent execution reporting, not raw system logs.
- [ ] Run `bun test tests/execution-narration.test.js` and verify it fails because the module does not exist.

## Task 2: Narration Helper Implementation

- [ ] Create `public/assets/execution-narration.js`.
- [ ] Implement `createExecutionNarrationState`, `applyNarrationEvent`, `getNarrationPhaseLabel`, and `formatNarrationProgress`.
- [ ] Run the focused test until it passes.

## Task 3: Frontend Wiring

- [ ] Initialize/reset narration state with each task.
- [ ] Render one Agent execution panel when `task.started`, `node.*`, `command.*`, `wiki.completed`, or `task.*` events arrive.
- [ ] Keep command detail loading available, but make it secondary and folded.
- [ ] Avoid duplicate command cards when transcript/tool events are already present.

## Task 4: Styling And Verification

- [ ] Add CSS for timeline rows, progress meter, current action, and raw output disclosure.
- [ ] Run focused tests and then `bun test`.
- [ ] Manually start `bun run dev` and verify a task shows Agent-style progress narration.
