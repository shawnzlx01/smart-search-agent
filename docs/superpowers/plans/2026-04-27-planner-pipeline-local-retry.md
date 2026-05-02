# Planner Pipeline Local Retry Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Split planning into LLM intent/keyword generation plus deterministic source routing and plan assembly, then retry only the failed planning component up to a bounded retry budget.

**Architecture:** Keep the existing LangGraph node shape (`planner -> evaluator -> discovery`) but change the planner internals into a small pipeline. The LLM planner owns semantic intent/aspect/keyword generation; source selection and sourcePlan assembly are deterministic. The evaluator returns structured `decision` and `retryTargets`; workflow proceeds after retry budget exhaustion if the assembled plan is executable.

**Tech Stack:** Bun, JavaScript ES modules, Zod, LangGraph `StateGraph`, existing source catalog and task-store artifacts.

---

### File Map

- Create `src/lib/source-router.js`: deterministic aspect/contentType to sourceKey routing.
- Create `src/lib/plan-assembler.js`: converts intent keyword plans and routed sources into existing `sourcePlans`.
- Modify `src/agents/planner.js`: preserve `createPlannerAgent().plan()` API, but internally use LLM for intent/keywords only and deterministic modules for sources/assembly. Accept `previousPlan` for local retry.
- Modify `src/agents/evaluator.js`: add `decision`, `retryTargets`, `warnings`, and `aspectEvaluations`, while keeping legacy `isMatch/problems/keywordAdvice/sourceAdvice` compatibility.
- Modify `src/agents/workflow.js`: pass `previousPlan`, summarize new evaluator fields, route by decision/score, and force-proceed after max planning retries when `sourcePlans` are executable.
- Add tests in `tests/source-router.test.js`, `tests/plan-assembler.test.js`; update `tests/planner.test.js`, `tests/evaluator.test.js`, and `tests/search-workflow.test.js`.

### Execution Tasks

- [ ] **Task 1: Tests for source routing and plan assembly**
  - Add tests proving product/article/discussion/trend aspects route to concrete existing source keys.
  - Add tests proving keywordMode `none` sources do not require per-keyword binding problems.
  - Add tests proving assembled output remains compatible with `sourceCatalog.buildDiscoveryCommands(plan)`.

- [ ] **Task 2: Tests for planner pipeline and local retry**
  - Add tests proving initial planning calls the LLM once for intent/aspect/keywords.
  - Add tests proving source-only feedback reuses `previousPlan.intentPlan` and does not call the LLM.
  - Add tests proving keyword feedback calls the LLM and preserves deterministic source assembly.

- [ ] **Task 3: Tests for evaluator decision semantics**
  - Add tests proving legacy evaluator responses still normalize.
  - Add tests proving `decision=revise`, `score >= threshold`, and executable plans can proceed with warnings.
  - Add tests proving `retryTargets` distinguishes keyword/source/assembler issues.

- [ ] **Task 4: Tests for workflow retry budget**
  - Add workflow test where evaluator returns source retry targets, planner receives `previousPlan`, and only source planning changes.
  - Add workflow test where evaluator keeps rejecting until retry budget is exhausted, then discovery runs with `forcedProceed`.
  - Add workflow test where exhausted budget with no executable `sourcePlans` still fails.

- [ ] **Task 5: Implement deterministic modules**
  - Implement `routeSourcesForIntentPlan({ intentPlan, sourceCatalog, feedback })`.
  - Implement `assembleSearchPlan({ intentPlan, sourceRoutes })`.

- [ ] **Task 6: Implement planner pipeline**
  - Add intent/aspect schema.
  - Support legacy model responses with `sourcePlans` for existing tests and compatibility.
  - Support source-only local retry without LLM when `previousPlan.intentPlan` exists.

- [ ] **Task 7: Implement evaluator/workflow changes**
  - Normalize evaluator outputs to include both legacy and new fields.
  - Route by `decision`, `score`, executable plan, and retry budget.
  - Store forced-proceed metadata in evaluation summary/artifacts.

- [ ] **Task 8: Verification**
  - Run focused tests for changed modules.
  - Run `bun test`.
  - If possible, run `bun run dev` and curl the affected search endpoint.
