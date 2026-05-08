# Persisted Artifacts Right Panel Design

## Goal

The right-side article panel should stay hidden while the agent is only discovering or crawling sources. It should appear after crawled article data has been written to disk and the task detail payload contains persisted markdown artifact URLs.

## Current Behavior

The frontend currently builds right-panel article entries from live crawl events such as discovery candidates, detail command status, and accepted items. Those entries can open the right panel before markdown files exist, and some entries do not have readable `artifactUrl` values yet.

Persisted data is available through `/api/search/:taskId/detail`. The detail payload includes `items`, `platforms`, and per-item `artifactUrl` values after `taskStore.writeItems()` writes markdown files under `data/tasks/...`.

## Proposed Behavior

- Live crawl events may continue to drive execution narration and chat messages.
- Live crawl events must not open or update the right-side article panel.
- The right-side article panel should render only articles that have a persisted `artifactUrl`.
- New live tasks should show the panel after `task.data_ready` triggers a detail fetch and the returned snapshot includes persisted articles.
- Historical tasks should show the panel immediately when the snapshot already contains persisted articles.
- Articles without persisted markdown should not be listed in the right panel.

## Implementation Shape

- Add an artifacts helper that derives persisted articles from task detail snapshots by filtering to entries with `artifactUrl`.
- Update `public/assets/app.js` so `updateArtifactPanelFromTask()` uses the persisted-only helper.
- Make `updateArtifactPanelFromEvent()` stop mutating article panel state from live events.
- Keep `fetchTaskDetail()` calls for `task.data_ready`, `wiki.completed`, and final task events.

## Testing

- Add a frontend artifacts test proving persisted-only collection drops task items without `artifactUrl`.
- Add a frontend artifacts test proving live crawl events still produce non-persisted entries in the lower-level event helper, but persisted-only collection from a pre-write snapshot remains empty.
- Run `bun test tests/frontend-artifacts.test.js`.
- Run the full `bun test` suite.
