# agent-ready

> 构建任何东西，同时让代码仓库始终对 Agent 清晰可读。

[English](./README.md)

`agent-ready` 让代码项目的工程协作面保持明确：真实入口、可运行命令、验证规则、路径边界，以及 Agent 指令的所有权。它不会替你决定要做什么，也不会引导产品、功能或架构选择。

项目提供两条入口：

- **开始一个新的 Codex 代码项目：**安装 `bootstrap-agent-friendly-project` Skill。它会在仓库成形过程中，安静地维护根 `AGENTS.md` 中一小段基于事实的契约。
- **维护逐渐成熟的 JavaScript/TypeScript 仓库：**使用 CLI 扫描仓库、生成适配器、诊断漂移，并运行仓库声明的验证。

Skill 对项目内容和编程语言保持中立。v0.5 CLI 的扫描范围有意更窄：它理解 JavaScript/TypeScript 仓库中的 npm、pnpm、Yarn 和 Bun 证据，不声称普遍支持 Python、Rust 或任意多语言项目。

## 最好的使用方法：直接告诉 Agent

用户不需要先记住所有 CLI 命令。安装 Skill 后，在项目目录中新建一个 Codex 任务，直接说：

```text
读取这个仓库的内容和 AGENTS.md，先为我介绍项目，然后使用仓库原生的命令在本机安装并运行它。修改文件前，说明项目入口、验证命令、生成路径、只读路径、敏感路径，以及仍未确认的事实。未经我明确批准，不要执行外部或生产环境部署。
```

这个项目最好的使用方法，就是和 Agent 说：**“读取内容，为我介绍，部署项目。”** 这里的“部署”默认指在本机安装和运行项目；发布、生产写入、凭据、付费操作和外部服务仍然需要用户明确决定。

Skill 或 CLI 不会自行优化产品策略，也不会自动重写项目架构。它优化的是仓库与 Agent 之间的工程接口：

- **任意语言的新项目：**Skill 在项目成形时，只记录已确认的目标、入口、原生命令、确定性验证和路径边界。
- **逐渐成熟的 JS/TS 项目：**CLI 还能识别包管理器与 scripts 证据、生成受管适配器、诊断漂移、给出只读优化计划，并检查声明的契约。
- **Python、Rust、Go、数据或文档项目：**Skill 可以用语言中立的方式维护早期项目入口；具体实现仍由项目指令和语言原生工具完成。v0.5 CLI 不声称支持这些技术栈的成熟项目扫描。
- **所有适用路径：**Agent 减少对命令和结构的猜测，避开生成或敏感文件，运行仓库自己的验证，并为下一次任务留下可复用证据。

成功的含义是：Agent 找到正确入口、使用正确命令、遵守声明边界、执行真实验证，并报告剩余不确定性；它不意味着每次代码修改都会自动正确。

## 用 Codex Skill 开始新项目

以下方式只下载并解压最新 Skill，不执行下载的代码。

### PowerShell

```powershell
$archive = Join-Path $env:TEMP "bootstrap-agent-friendly-project.zip"
$codexHome = if ($env:CODEX_HOME) { $env:CODEX_HOME } else { Join-Path $HOME ".codex" }
$skills = Join-Path $codexHome "skills"
New-Item -ItemType Directory -Force -Path $skills | Out-Null
Invoke-WebRequest `
  https://github.com/zh3zhou/agent-ready/releases/latest/download/bootstrap-agent-friendly-project.zip `
  -OutFile $archive
Expand-Archive -LiteralPath $archive -DestinationPath $skills -Force
```

### macOS 或 Linux

```sh
archive="${TMPDIR:-/tmp}/bootstrap-agent-friendly-project.zip"
skills="${CODEX_HOME:-$HOME/.codex}/skills"
mkdir -p "$skills"
curl -fL \
  https://github.com/zh3zhou/agent-ready/releases/latest/download/bootstrap-agent-friendly-project.zip \
  -o "$archive"
unzip -o "$archive" -d "$skills"
```

确认 `<CODEX_HOME>/skills/bootstrap-agent-friendly-project/SKILL.md` 已存在，然后在新的或刚完成 scaffold 的代码项目中发起一个**新的 Codex 任务**。Skill 在任务上下文建立时被发现，根据请求和仓库状态触发，不通过 shell 命令调用，也不会安装 hook 或启动持久进程。

Skill 只能创建或更新根 `AGENTS.md` 中的以下标记块：

```text
<!-- agent-friendly-bootstrap:start -->
...
<!-- agent-friendly-bootstrap:end -->
```

它只记录已确认的事实。未知命令、入口、技术选择和路径继续保持未知。标记块之外的内容归用户所有；如果标记冲突或不完整，Skill 会报告冲突，不会重写文件。

当项目已有真实可运行入口和至少一个确定性验证命令时，标记块进入 settled 状态，随后由正常的项目指令接管。settled 的 JS/TS 项目可能收到一次安静的 CLI 移交建议；不属于当前 CLI 支持范围的项目不会收到该建议。

## 将成熟中的 JS/TS 仓库移交给 CLI

要求：Node.js 20 或更高版本，以及使用 npm、pnpm、Yarn 或 Bun 的 JS/TS 仓库。

安装最新 GitHub Release tarball：

```sh
npm install --global https://github.com/zh3zhou/agent-ready/releases/latest/download/agent-ready.tgz
```

如果仓库已经有根 `AGENTS.md`，初始化时保留其所有权：

```sh
agent-ready scan --path .
agent-ready init --preserve-agents --path .
agent-ready doctor --path .
agent-ready check --path .
```

`--preserve-agents` 要求根 `AGENTS.md` 已存在且是普通文件，不能与 `--force` 同时使用，并保持该文件字节级不变。生成的契约会把它记录为 user-owned；后续 `generate` 只更新受管理的其他适配器，不会覆盖用户拥有的根文件。

如果仓库还没有 `AGENTS.md`，使用普通初始化：

```sh
agent-ready init --path .
```

核心命令：

| 命令 | 用途 |
| --- | --- |
| `agent-ready scan --json` | 只读检查探测到的仓库证据。 |
| `agent-ready init` | 创建 `agent.project.yaml` 和受管理的 Agent 适配器。 |
| `agent-ready generate` | 根据契约重新生成受管理的适配器。 |
| `agent-ready doctor` | 诊断缺失或陈旧的仓库指引。 |
| `agent-ready optimize --plan` | 生成只读优化计划。 |
| `agent-ready check` | 运行本地就绪度与验证门禁。 |

CLI 不依赖在线 Agent 也可以使用；GitHub 和 CI 集成都不是必需条件。

## Node.js API

包根入口只公开核心的初始化与重新生成操作：

```js
import { generateProject, initProject } from "agent-ready";

await initProject(process.cwd(), { preserveAgents: true });
await generateProject(process.cwd());
```

`preserveAgents: true` 与 CLI 参数具有相同的前置条件和所有权行为。`initProject` 返回 `{ project, scan }`；`generateProject` 在重新生成受管适配器后返回已加载的项目契约。

## Release 与可复现安装

GitHub Releases 是 v0.5 唯一分发渠道。包继续标记为 `private`，避免意外发布到 npm。

前面的 `latest` URL 是便于使用的移动别名。可复现安装应使用固定的 v0.5.0 资产：

```text
https://github.com/zh3zhou/agent-ready/releases/download/v0.5.0/agent-ready-0.5.0.tgz
https://github.com/zh3zhou/agent-ready/releases/download/v0.5.0/bootstrap-agent-friendly-project-0.5.0.zip
```

每个资产旁边都有 `.sha256` 文件。资产跨越信任边界时，请先校验再安装。

## 本项目不作出的承诺

- 不替用户决定产品目标、目标用户、功能、优先级、语言、框架或架构。
- 不保证代码更好、幻觉更少或程序必然正确。
- 仓库内附带的 repository fixtures 是用于确定性行为和回归检查的本地合成测试案例。带 provenance 的 trace fixtures 还包含已脱敏的模拟、审查和少量本地 Agent 运行；它们不是公共 benchmark 证据。
- 可选的评估实验室是内部证据工具，其结果不能脱离记录过的 fixtures 和运行条件泛化。

## 可选 Runtime 与评估实验室

有明确需求时，仍可显式使用有边界的 Agent Runtime 和评估实验室：

```sh
agent-ready runtime help
agent-ready lab help
```

Runtime 使用声明式任务契约、隔离 workspace、验证以及 apply 前的明确批准。普通的 scan、init、generate 或 check 不会激活 Runtime。

## 开发验证

```sh
npm ci
npm test
npm run lint
npm run verify
npm run eval:dry
npm run check
npm run public:check
npm run skill:check
npm run pack:check
npm run deploy:check
```

`npm run deploy:check` 会构建两种发布资产，将它们安装到隔离的临时 Codex/npm 位置，实际调用安装后的 CLI，并在保留用户自有 `AGENTS.md` 的前提下初始化和检查一个临时项目。`npm run release:build` 会在本地把发布资产生成到 `dist/release/`。推送 `v*` tag 后，工作流运行相同检查并创建 GitHub Release；它绝不会发布到 npm。

## 许可证

[MIT](./LICENSE)
