# 仓库指南

## 项目结构与模块组织
`src/index.js` 是 Bun 入口文件：它加载环境变量并启动服务器。`src/app.js` 负责组合 Hono 应用、中间件、CORS 和错误处理。请将路由处理器放在 `src/routes/` 中，将请求级通用逻辑放在 `src/middlewares/` 中，将配置辅助函数放在 `src/lib/` 中。当前示例包括 `src/routes/api.js`、`src/middlewares/request-context.js` 和 `src/lib/env.js`。规划产物放在 `docs/superpowers/` 下。使用 `.env.example` 作为本地支持配置项的来源。

## 构建、测试与开发命令
依赖变更后运行 `bun install`，以刷新 `bun.lock`。使用 `bun run dev` 进行带热重载的本地开发，使用 `bun run start` 进行普通启动。目前没有构建步骤，因为该服务直接运行在 Bun 上。

## 代码风格与命名规范
遵循现有 JavaScript 风格：ES modules、2 空格缩进、单引号、不使用分号，并且 import 路径需要显式带 `.js`。优先使用小模块和命名导出。路由工厂使用 `createXRouter` 命名，函数和变量使用 camelCase，常量使用 `DEFAULT_*`，文件名使用 kebab-case，例如 `request-context.js`。处理器应以 JSON 为主，并在适用时在日志和 API 响应中保留 `requestId`。

## 测试指南
目前尚未配置自动化测试，所以每次变更都需要提供手动验证说明。至少运行 `bun run dev`，并使用 `curl` 测试受影响的 endpoint 或配置路径。如果添加测试，请将测试放在 `tests/` 目录，或放在对应模块旁边，并在 `package.json` 中添加 `bun test` 脚本。每个新路由或解析器至少覆盖一个成功用例和一个失败用例。

## Commit 与 Pull Request 指南
此 checkout 不包含 `.git` 元数据，所以无法从本地历史推断 commit 规范。使用简短的祈使句标题，例如 `add ping route logging` 或 `refactor env parsing`。Pull Request 应保持聚焦，说明行为变更，列出手动验证步骤，并在 API 契约变更时包含示例请求或 JSON 响应。如果涉及 `.env` 或 CORS 影响，需要明确说明。
