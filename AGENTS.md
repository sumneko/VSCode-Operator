# AGENTS.md

本仓库唯一的 AI/代理指令入口。人类文档见 [docs/README.md](docs/README.md) 与 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)；改动调试器或 MCP 相关代码前，请先读 `docs/ARCHITECTURE.md`。`.github/copilot-instructions.md` 仅为指向本文件的指针，不要在其中重复维护内容。

## 项目定位

`vscode-operator` —— TypeScript 编写的 VS Code 扩展（发布者 `sumneko`），通过 `vscode.lm.registerTool` 把 VS Code 的编辑器/诊断/调试能力暴露为 Language Model Tools，并在进程内提供 MCP 服务栈（`McpProxyServer` + `LmToolsMcpBridgeServer`）。所有逻辑都跑在 Extension Host 内，没有 sidecar 进程，因此工具能读取实时编辑器状态。

## 常用命令

```bash
npm install
npm run compile   # tsc -p ./ -> dist/
npm run watch     # 增量编译
npm run lint      # eslint src --ext .ts
```

- 未配置测试（`npm test` 是空实现）。验证方式：按 `F5` 启动 Extension Development Host 手动测试。
- 扩展入口 `src/extension.ts`；`package.json` 的 `main` 指向 `./dist/extension.js`，所以启动前必须先编译。
- 引擎要求 VS Code `^1.105.0`。

## 仓库结构

```text
src/extension.ts             # 激活、工具注册、命令、配置监听
src/features/commandTool.ts  # 编辑器/LSP/命令类工具
src/features/problemsTool.ts # 诊断工具 + glob 过滤
src/features/debugTool.ts    # 调试控制 + DAP 检查类工具
src/features/index.ts        # 统一导出
src/mcp/proxyServer.ts       # 固定端口代理（默认 19191）
src/mcp/bridgeServer.ts      # 每窗口一个 bridge（port+1、port+2…），MCP 工具面
src/test/suite/index.ts      # 测试占位
docs/                        # README.md、ARCHITECTURE.md、release-rules.md
CHANGELOG.md                 # 发布历史（根目录，vsce 默认打包）
.github/                     # copilot-instructions.md（指针）、workflows
```

## 增改工具的同步点

一处改动要同步四处（外加本文件的《工具使用规范》段）：

1. `package.json` → `contributes.languageModelTools`：`name`（`vscodeOperator_*`）、`toolReferenceName`、`displayName`、`modelDescription`、`userDescription`、`inputSchema`。
2. `src/features/<文件>.ts`：实现 `invoke(options, token)` 返回 `vscode.LanguageModelToolResult` 的类，以及入参类型。
3. `src/features/index.ts`：导出该类。
4. `src/extension.ts`：在 `context.subscriptions` 内 `vscode.lm.registerTool("vscodeOperator_<name>", new ...Tool())`。

工具的新增或调用时机变化，还要更新本文件下方《工具使用规范》小节。

若该工具还需被外部 MCP 客户端调用，检查 `src/mcp/bridgeServer.ts`（`ALIAS_DEFINITIONS`、`toInvokeInput`），并保持兼容别名（`get_problems`、`get_diagnostics`、`hover`、`get_hover_info`）与原生 schema 一致。

`modelDescription` 是模型实际看到的内容，选择时机写在这里（例如 `readProblems` 明确写着「任何修复/重构前先调用」）。新增工具时保持这种风格。

## 已知坑

- URI 参数跨 JSON/MCP 边界会丢类型，需显式反序列化。
- `MarkdownString` 的 hover 内容无法被 `JSON.stringify` 序列化，要手动取 `value`（见 `commandTool.ts` 的 `hoverContentsToText`）。
- 工具定义里的 JSON schema 数组必须带 `items`。
- MCP SDK v1 的请求处理器要使用 schema 常量。
- bridge 会剥离目标工具 schema 未声明的路由参数（如 `workspacePath`），避免无参工具在多工作区路由下报错。
- 调试器代码不得使用 `vscode.debug.sessions`（当前类型定义中不存在）。用 `onDidStartDebugSession` / `onDidTerminateDebugSession` 维护注册表，并兜底 `vscode.debug.activeDebugSession`。
- 调试检查类调用必须有界：目标处于运行态时要快速返回而不是挂起，新增探测需保持同样约束。
- 不要用宽泛的 `**/*.md` 类搜索判断点号目录内容，部分工具会跳过 `.github/` 等目录，容易造成误判（本仓库即发生过）。

## 工具使用规范

本扩展提供的 `vscodeOperator_*` 工具，在 Agent 模式下应主动判断并调用，无需用户手动指示。

### 核心工具

- `vscodeOperator_readProblems`：用户提及「报错/修复/编译失败/类型错误/lint 问题」时，**第一步**先调用；任何修复或重构任务开始前先获取问题全貌；修复完成后再调用一次验证是否清零。
- `vscodeOperator_activeEditorSummary`：需要了解当前打开文件、语言或光标位置时调用（无入参）。
- `vscodeOperator_hoverTopVisible`：需要理解可视区域顶部某符号、类型或注释信息时调用（无入参）。
- `vscodeOperator_hoverAtPosition`：查询指定行列的 hover/类型信息（`line`、`column`，1-based）。
- `vscodeOperator_completionAt`：对**不熟悉的类型或 API**（不确定方法名/属性名）时，在写该段代码前集中查询 LSP 补全确认成员名（可选 `triggerCharacter`，如 Lua 用 `":"`、JS/TS 用 `"."`）。
- `vscodeOperator_executeCommand`：以上专用工具都不覆盖时使用，例如跳转定义、查找引用、触发快速修复、打开文件。不确定命令 id 时可先猜常见命令，如 `vscode.executeDefinitionProvider`。

### 调试器工具

用户要求启动调试、打断点、单步、查看变量、查看调用栈、求值表达式时，优先使用 `vscodeOperator_debug*`；需要减少来回请求时优先 `vscodeOperator_debugSnapshot`。

**会话清理规则：**

- 启动新调试会话前先检查是否存在旧会话。
- 调用 `vscodeOperator_debugStart` 之前，默认必须先清理旧会话（`vscodeOperator_debugControl` 且 `action="stop"`），除非用户明确要求复用。
- 第二次及后续启动调试前，默认先停掉已有会话。
- 前一次调试结果可能已被误用、或当前会话上下文不再可信时，必须先 `action="stop"` 断开旧会话再重新开始。
- 完成本次调试分析且不再需要继续时，主动停止当前会话，避免后续请求误复用旧会话。

**DAP 参数获取（避免猜参数）：**

- 优先调用 `vscodeOperator_debugSnapshot`，一次性获取 `topFrame/scopes/variables`。
- `threadId`：来自 `vscodeOperator_debugGetThreads`（或 `debugSnapshot`/`debugGetTopFrame`）。
- `frameId`：来自 `vscodeOperator_debugGetTopFrame` 或 `vscodeOperator_debugGetStackTrace`。
- `variablesReference`：来自 `vscodeOperator_debugGetScopes` 的 `scopes[*].variablesReference`。
- 拿不到 `topFrame` 时，先调用 `vscodeOperator_debugControl` 且 `action="pause"`，或继续运行到断点。

**异常断点：**

- 优先读取 `debugSnapshot`/`debugStatus` 返回的 `stopKind`/`stopState`。
- `stopKind` 或 `stopState.reason` 表示 `exception` 时，不要按普通断点处理；先检查异常信息与调用栈，再决定单步还是继续。
- 判断是否为异常停靠要用 `vscodeOperator_debugGetExceptionInfo`，不要从 `debugSnapshot` 的数据推断。

**断点触发时：**

- 必须检查断点所在文件及断点附近内容，结合上下文理解当前执行状态。
- 通过工具获取行附近内容（如 `read_file` 读取行区间、`vscodeOperator_hoverAtPosition` 查询符号信息），**不要自己清点换行符**推算行号或拼凑代码。
- 断点所在行处于「即将执行」状态：该行尚未执行，其变量值仍是执行前的值，判断结果须以此为基准。（改调试代码时勿回退此语义。）

### 通用原则

- Agent 模式下无需等待用户指示，主动调用合适工具收集上下文。
- 多个信息需求可串行调用多个工具，逐步拼出完整上下文再回答。
- 工具调用失败时，告知用户具体错误信息，不要静默忽略。

### 多工作区支持

- 连接到代理地址 `http://127.0.0.1:19191/mcp`。
- 调用 `hoverAtPosition` / `completionAt` 等工具时，用 `workspacePath`（绝对路径）指定目标工作区，例如 `{"workspacePath": "/path/to/projectA", "line": 10, "column": 5}`。
- 不提供 `workspacePath` 时代理会返回错误，客户端需明确指定工作区。

## MCP 服务栈

- 代理绑定 `127.0.0.1:19191`（仅首个实例使用配置端口，后续实例递增），通过 `/bridge-channel` 接收 bridge 注册，按 session/`workspacePath` 路由 `/mcp`，暴露 `/health`。
- 每个窗口的 bridge 自动选端口，经 SSE 注册到代理，在配置路径（默认 `/mcp`）提供 MCP。
- 配置项：`vscodeOperator.mcpBridge.enabled|host|port|path`。命令：`vscodeOperator.mcpBridge.showStatus`、`vscodeOperator.mcpBridge.restart`。
- `SERVER_INSTRUCTIONS` 与 `vscode-operator://tools`、`vscode-operator://tool-schema`、`vscode-operator://usage` 资源是面向模型的契约，工具行为变化时要同步更新。

## 发版

发版、打 tag、更新 changelog 时遵循 `docs/release-rules.md`。要点：同步修改 `package.json` 的 `version` 与 `package-lock.json` 的两处版本；在根目录 `CHANGELOG.md` 顶部新增双语 `中文。 / English.` 段落；执行 `npm run compile`；提交信息格式 `release: <version>`；然后打 tag 并推送。禁止删除历史 changelog、禁止覆盖已有 tag，除明确要求外不要生成独立的 `RELEASE_NOTES_*.md`。

打包命令需显式指定 README 路径（`CHANGELOG.md` 仍在根目录，无需参数；两个 CI workflow 已如此）：

```bash
npx @vscode/vsce package --readme-path docs/README.md
```

## 代码风格

- TypeScript 使用 `node:` 前缀导入（`node:path`），`import * as vscode from "vscode"`。
- 缩进风格各文件不统一（`features/index.ts` 用 tab，其余多为 2 空格），改哪个文件就跟随哪个文件。
- `CHANGELOG.md`（根目录）词条为双语（中文 / English），按版本追加；用户可见的行为变化都要记录。

## 文档契约

- 本文件是唯一指令入口，工具行为与调用时机变化时同步更新对应小节。
- `.github/copilot-instructions.md` 只保留指向本文件的指针（该路径是 VS Code/GitHub Copilot 的自动加载约定，**不要移动**；Copilot 会同时加载两份并按优先级合并，因此正文只能有一处）。
- 文档归属：`AGENTS.md`、`CHANGELOG.md` 在根目录（后者是发布产物，vsce 默认约定），人类与流程文档在 `docs/`。
- `README.md` 位于 `docs/` 不符合 vsce 根目录默认约定，打包时必须带 `--readme-path docs/README.md`，否则 `vsce package` 会因找不到 README 而失败。
