# agent-ready

> 把经过验证的仓库事实编译成最小、可追溯、可检测漂移的 Agent 工作契约。

[English README](./README.md)

`agent-ready` 是面向 JavaScript/TypeScript 仓库维护者的本地 CLI。它从仓库已经声明的配置中识别命令和边界，以文件位置说明证据，暴露冲突与未知项，并且可以在不猜测缺失事实的前提下生成短小的 `AGENTS.md`。

> **Development Preview — `0.6.0-development-preview.0`**
>
> 只读审计、零写入预览、最小契约、所有权检查和漂移检测已经实现。竞品人工评审和正式 Agent Pilot 尚未完成，因此目前不声称优于其他工具，也不声称能提高 coding Agent 的任务成功率。本预览只从源码提供，不是 npm 正式发布。

## 写入前先查看证据

```sh
node ./bin/agent-ready.js audit --compact --path ../your-project
```

来自固定 Chalk 演示的真实输出节选：

```text
Repository evidence audit: chalk
Type: library | Files scanned: 34

Confirmed (5)
- Package manifest: package.json
- Package name: chalk
- Package script: test: xo && c8 ava && tsd
- Declared entrypoints: {"main":"./source/index.js","exports":"./source/index.js"}

Conflicts (0)
- None

Unknown (4)
- No package-manager declaration or lockfile was found; a default package manager was not inferred.

Top actions (4)
1. [high/low friction] Declare the package manager
```

`audit` 可以在仓库初始化前运行，默认不写文件。它输出 `confirmed`、`conflicted`、`unknown`、证据位置和排序后的建议，不输出全局 readiness 总分。

## 试用 Development Preview

要求 Node.js 20+，以及带 npm、pnpm、Yarn 或 Bun 证据的 JavaScript/TypeScript 仓库。

```sh
git clone --branch preview/v0.6 --single-branch https://github.com/zh3zhou/agent-ready.git
cd agent-ready
npm ci
node ./bin/agent-ready.js audit --compact --path ../your-project
```

确认审计结果后，先预览初始化，不写入目标仓库：

```sh
node ./bin/agent-ready.js init --preview --profile minimal --adapters agents --path ../your-project
```

如果预览正确：

```sh
node ./bin/agent-ready.js init --profile minimal --adapters agents --path ../your-project
node ./bin/agent-ready.js check --path ../your-project
```

预览会列出准备创建、更新、删除和保留的文件，事实来源，被省略的未知项，行数、字节数、重复规则和 minimal 预算结果。

## 已经实现

- 使用 `confirmed`、`conflicted`、`unknown` 的事实审计。
- text、Markdown、compact 和 JSON 输出。
- `minimal` 与 `complete` 生成配置。
- 选择性 adapter，不默认生成全部上下文格式。
- 零写入初始化预览。
- 50 行、3 KB 的 managed minimal 预算。
- 只生成有证据支持的命令；未知包管理器继续保持 unknown。
- 保留用户拥有的 `AGENTS.md`。
- managed 文件所有权标记和来源 checksum。
- package scripts、lockfile、CI、路径规则和生成契约漂移检测。
- 不依赖在线 Agent 服务的 CLI 与 Node.js API。

## minimal 会生成什么

managed minimal `AGENTS.md` 只包含：

- 已确认的入口和仓库原生命令；
- 由项目 scripts 支持的必需验证；
- generated、readonly 和 sensitive 路径边界；
- 已经存在于项目契约中的特定禁止事项。

它不会加入通用编程建议、项目宣传、大段架构总结、猜测命令或重复规则。

## 保留已有 AGENTS.md

```sh
node ./bin/agent-ready.js init --preview --preserve-agents --profile minimal --adapters agents --path ../your-project
node ./bin/agent-ready.js init --preserve-agents --profile minimal --adapters agents --path ../your-project
```

`--preserve-agents` 要求根目录已有普通 `AGENTS.md`，不能和 `--force` 同时使用，并保证该文件逐字节不变。后续生成只更新由 `agent-ready` 管理的文件。

## complete 与多 adapter

只有确实需要详细文档或多个 Agent adapter 时再使用：

```sh
node ./bin/agent-ready.js init --profile complete --adapters agents,claude,gemini,copilot,cline,aider --path ../your-project
```

新的 CLI 路径默认使用 `minimal + agents`。为了兼容旧 API，`initProject(root)` 在没有传入 profile 时仍然默认使用 `complete`。

## Node.js API

```js
import {
  auditRepository,
  generateProject,
  initProject,
  planProjectInitialization
} from "./src/index.js";

const audit = await auditRepository({ root: process.cwd() });
const preview = await planProjectInitialization({
  root: process.cwd(),
  profile: "minimal",
  adapters: ["agents"]
});

await initProject({
  root: process.cwd(),
  profile: "minimal",
  adapters: ["agents"]
});
await generateProject(process.cwd());
```

推荐对象式调用；兼容的 `(root, options)` 签名继续保留。

## 当前限制

- 成熟仓库的证据提取目前只面向 JavaScript 和 TypeScript。
- Python 契约提取计划放在 v0.7，目前还不是已支持能力。
- CLI 不替用户决定产品目标、架构、框架或依赖。
- 正确的工作契约不能保证代码正确或 Agent 一定完成任务。
- Runtime 和 evaluation lab 是显式高级入口；普通 audit、init、generate 和 check 不会运行在线 Agent。
- v0.6 还没有 npm 包、GitHub tag 或 GitHub Release。

## 与评分型工具的差异

相邻工具通常强调语言覆盖、检查数量、成熟度分数、可视化报告或自动修复。`agent-ready` 正在验证一个更窄的方向：

- 将事实区分为 confirmed、conflicted 和 unknown；
- 生成条款能够追溯到仓库证据；
- 缺失命令不会根据惯例被猜出来；
- 默认契约有严格上下文预算；
- 生成后继续检查所有权和漂移；
- 价值主张最终需要真实 Agent 任务验证，而不是从 readiness 分数推断。

这只是产品设计差异，不是“更好”的证据。参见[相邻工具证据矩阵](./docs/research/competitor-comparison.md)。

## 欢迎反馈

如果发现以下问题，请提交 [GitHub issue](https://github.com/zh3zhou/agent-ready/issues)：

- confirmed 事实错误；
- 应该发现但遗漏的仓库冲突；
- 没有证据支持却被生成的命令；
- `init --preview` 意外写入仓库；
- `check` 应发现但漏掉的漂移；
- minimal 契约仍然过长或缺少关键边界。

请尽量附上 commit、Node.js 版本、命令、脱敏输出和最小复现。不要在公开 issue 中粘贴私有仓库内容或凭据。

## 研究与声明边界

相关论文支持继续研究“最小、相关、经过验证的上下文”，但没有证明 `agent-ready` 已经有效。项目设计了竞品人工 worksheet 和正式 36 次 Agent Pilot，但它们尚未完成，并且保存在公开源码历史之外。在这些门槛完成前：

- 不允许给竞品排名；
- 不声称任务成功率或成本得到改善；
- 合成 fixtures 只是回归测试，不是公开 benchmark 证据；
- 已规划但未运行的协议不能当作实验结果。

公开背景材料：

- [文献角色与产品推论](./docs/research/literature-and-design.md)；
- [相邻工具证据矩阵](./docs/research/competitor-comparison.md)；
- [Chalk 审计到契约记录](./docs/research/chalk-demo-transcript.md)；
- [Development Preview 状态](./docs/research/development-preview-status.md)；
- [Python v0.7 边界](./docs/research/python-v0.7-roadmap.md)。

## 路线图

1. 收集早期用户对事实错误、冲突遗漏、写入安全和漂移检测的反馈。
2. 完成 24 项人工比较评审。
3. 冻结隔离执行环境并运行描述性的 36 次 Pilot。
4. 根据证据决定是否发布稳定 v0.6 和 npm 包。
5. 为 v0.7 单独开发和验证 Python adapter。

## 开发验证

```sh
npm ci
npm test
npm run lint
npm run check
npm run verify
npm run public:check
npm run skill:check
npm run pack:check
npm run deploy:check
```

安全报告：[SECURITY.md](./SECURITY.md)。许可证：[MIT](./LICENSE)。
