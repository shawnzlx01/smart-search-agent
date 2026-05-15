current task: Fix LangChain jsonMode structured output parsing when AIMessage content is a block array.

completed steps:
- Recovered active task after compaction.
- Confirmed current code uses withStructuredOutput(..., { method: 'jsonMode' }) in planner, evaluator, and result-validator.
- Confirmed LangChain StructuredOutputParser inherits BaseOutputParser behavior that JSON.stringify()s non-string message content.
- Added regression coverage for planner, evaluator, and result-validator AIMessage content block responses.
- Added a shared jsonMode output parser helper.
- Switched planner, evaluator, and result-validator jsonMode calls to includeRaw and local parsing.
- Verified target tests and full test suite.

in-progress work:
- none

changed files:
- src/lib/json-mode-output.js
- src/agents/planner.js
- src/agents/evaluator.js
- src/agents/result-validator.js
- tests/planner.test.js
- tests/evaluator.test.js
- tests/result-validator.test.js
- CODEX_STATUS.md

commands still running:
- none

next step:
- Ready for review.

verification still needed:
- none; latest verification: bun test, 182 pass / 0 fail.
