<p align="center"><img alt="" src="./website/assets/weave-mark.svg" width="64"></p>

<h1 align="center">Weave · 织序</h1>

<p align="center">
  <strong>织散为序，编思成器。</strong><br>
  <sub>Weave scattered threads into order — turn thought into craft.</sub>
</p>

<p align="center">本地优先的桌面 AI 工作台，在一个项目里讨论需求、执行任务、核对代码改动。</p>

<p align="center">
  <a href="https://github.com/huangrx6/weave/releases/latest">下载桌面版</a> ·
  <a href="https://huangrx6.github.io/weave/">官网</a> ·
  <a href="https://huangrx6.github.io/weave/guide.html">使用手册</a> ·
  <a href="https://huangrx6.github.io/weave-plugins/">插件市场</a> ·
  <a href="https://huangrx6.github.io/weave-skills/">技能库</a> ·
  <a href="https://github.com/huangrx6/weave-mcps">MCP 清单</a> ·
  <a href="https://github.com/huangrx6/weave/issues">反馈问题</a>
</p>

![Weave 项目空间](./website/assets/screens/projects-light.png)

## 从一个项目开始

1. 下载适合 Apple 芯片 Mac 或 Windows x64 的[安装包](https://github.com/huangrx6/weave/releases/latest)。旧版本可能仍使用 Pi Studio 文件名。
2. 在系统设置中连接模型，打开本地项目，确认当前分支、执行者和工具权限。
3. 试试「只读梳理这个项目，从入口追到数据层，列出关键文件和测试命令」。打开画板，按轮次回看提问、回复和执行过程。
4. 在同一段对话里追问，或选择「对比两种方案」启动并行任务。需要并行修改时选用独立的 Git 工作树，交付前对照代码变更和测试结果。

上图使用开发版和演示数据。功能与入口可能随版本变化。

## 常用入口

| 任务 | 去哪里 |
| --- | --- |
| 回看一轮执行，沿原来的思路继续 | [画板与对话](https://huangrx6.github.io/weave/workbench.html#conversations)展示同一份消息和执行记录。执行记录来自 Pi Durable。 |
| 给实现、审查和调研分配不同职责 | [Bot 管理](https://huangrx6.github.io/weave/models-harness.html#subagents)保存指令、模型、技能、工具与执行方式。内置引擎与外部 CLI 各自有权限边界。 |
| 让例行任务按计划运行 | 在[执行日程](https://huangrx6.github.io/weave/automation-remote.html)安排任务，通过运行记录排查失败。需要跨设备时可连接 SSH 主机或配对手机。 |
| 为项目添加工具 | [能力中心](https://huangrx6.github.io/weave/plugins-ecosystem.html)管理插件、MCP、技能与扩展。官方插件独立维护在 [weave-plugins](https://github.com/huangrx6/weave-plugins)。 |

旧客户端若无法刷新插件目录，可添加官方源 `https://huangrx6.github.io/weave-plugins/registry.json`。旧仓库链接可通过 GitHub 跳转，Pages 资源请使用新地址。

## 一段对话，两种读法

想跟进最新回复，打开「对话」按时间顺序阅读。想查上一轮问了什么、执行了哪些操作，切到「画板」按轮次查看。两个视图共用输入框、消息、执行过程和审批状态。切换视图不会重新发送问题，也不会额外调用模型。

## 数据、权限与兼容性

远程模型会收到执行所需的上下文。使用外部 CLI 或远程主机前，请确认项目的数据约束。扩展中的 Node.js 代码以受信任代码在主进程执行。独立界面由 `pi-ext://` 和受控 iframe 承载，文件完整性校验不能限制主进程代码的访问范围。

旧存储版本使用 `~/.pi-studio/` 与 `~/.pi-studio-dev/`。以下说明适用于已启用新存储的开发版本。升级前建议退出应用并备份，以运行版本显示的实际目录为准。

- **本地优先存储**：Weave 将数据库和托管文件保存在 `~/.weave/`，开发模式默认隔离到 `~/.weave-dev/`。首次升级会迁移对应环境的旧目录，并在升级表结构前将数据库快照保存到 `backups/sqlite/`。应用不读取或修改旧版 `~/.pi` 目录。项目级资源位于工作区的 `.weave/`，开发模式使用 `.weave-dev/`。
- **数据库说明**：`weave.sqlite` 中应用表统一以 `weave_` 开头。可在 `weave_schema_comments` 中按 `table_name` 和 `column_name` 查询中文说明 `comment`。字段名为空字符串的记录对应整张表。

插件清单、扩展清单和 SDK 命令保留 `pi-studio` 协议名称。已有扩展无需因品牌更名重命名文件。参见[扩展开发手册](https://huangrx6.github.io/weave/plugin-dev.html)和[示例扩展](./examples/extensions/agent-starter)。

## 本地开发

两个长期分支各有用途。[`dev`](https://github.com/huangrx6/weave/tree/dev) 用于日常开发和联调，[`main`](https://github.com/huangrx6/weave/tree/main) 保留已集成的代码。合入前可[对比两个分支](https://github.com/huangrx6/weave/compare/main...dev)。要复现某个安装包的行为，请以 [Releases](https://github.com/huangrx6/weave/releases) 中对应的标签为准。

推荐使用 [.nvmrc](./.nvmrc) 指定的 Node.js 24.24.0 和 [package.json](./package.json) 锁定的 pnpm 版本。桌面原生模块的构建工具支持 Node.js 22.22.2 以上的 22.x、24.15.0 以上的 24.x，以及 26.0.0 及以上版本。

```sh
git clone --branch dev https://github.com/huangrx6/weave.git
cd weave
pnpm install --frozen-lockfile
pnpm run dev
```

开发版默认使用 `127.0.0.1:5180`。换端口可运行 `pnpm dev --port 5181`，也可以设置环境变量 `WEAVE_DEV_PORT=5181`，命令行参数优先。端口被占用时启动会停止。切换端口前请先退出正在运行的 Weave 开发版，同一份开发数据只允许一个桌面实例。只启动前端可用 `pnpm run web --port 5181`。

`electron/main/` 承载应用生命周期、运行时与业务域，`electron/preload/` 提供隔离桥接。桌面界面在 `web/src/`，远程协议、中继和移动端在 `remote/`，公开手册及官网在 `website/`。详见[架构说明](https://huangrx6.github.io/weave/architecture.html)和[开发约定](./AGENTS.md)。

```sh
pnpm run extension:schema
pnpm test
pnpm run build
git diff --check
pnpm run qa:website
```

官网和手册直接维护在 [website/](./website/)。修改后运行 `pnpm run qa:website`。改动进入 `main` 后，[Website Pages](./.github/workflows/pages.yml) 部署该目录。桌面安装包与[官方插件市场](https://github.com/huangrx6/weave-plugins)各自发布。

[MIT 许可证](./LICENSE) · [第三方开源声明](./THIRD_PARTY_NOTICES.md)
