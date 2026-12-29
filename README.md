# Codex 契约模式

**先看分工，再批准派发。** `codex-subcontract` 是一个 Codex 插件。主智能体先写清每个子任务要改哪些文件、共用哪些接口、如何验收。你在对话中确认分工、模型和推理强度后，主会话调用原生子智能体并行开发，收齐回执后统一集成和验证。

[快速安装](#快速安装) · [使用提示](#使用提示) · [128 人示例](#多人审批) · [开发与测试](#开发与测试) · [MIT 许可](LICENSE)

![契约审批明细，按成员查看任务、可写文件、模型和推理强度](docs/review-10.png)

## 快速安装

已在 Windows 桌面版自带的 `codex-cli 0.180.0-alpha.5.1` 和 Node.js 24 上验证。需要 Node.js 22 或更高版本、Git，以及支持插件与原生子智能体的 Codex。插件运行时不需要安装第三方 npm 包。

在 PowerShell 中从 GitHub 安装。

```powershell
codex.exe plugin marketplace add ahao0150/codex-subcontract --ref main
codex.exe plugin add codex-subcontract@subcontract-local
codex.exe plugin list --marketplace subcontract-local --json
```

希望主会话在子任务完成后自动继续，请启用消息唤醒。

```powershell
codex.exe features enable wake_on_agent_messages
```

> [!IMPORTANT]
> `wake_on_agent_messages` 是用户级实验功能，也会影响其他对话。自动续跑会使用模型额度。若不启用，主会话结束后可能需要你发送一次「继续契约」，让它检查已到达的回执。

安装后新开一个项目会话，选择「契约模式」，或直接发送下面的要求。

> 使用契约模式开发任务看板。把状态管理、看板界面和测试拆给不同成员，先让我审批文件归属和模型。批准后用当前会话的原生子智能体并行实现，收齐结果后运行测试。

## 使用提示

> [!TIP]
> 第一次使用时，可以加上「只写契约，先不派发」。先检查两个成员有没有同时修改同一个文件，再决定是否调整任务边界。

- **减少重复设置**　默认继承主会话模型和推理强度。想给一组任务换模型，可以按文件名或任务搜索，再用「批量设置」。选项来自当前会话的模型目录。
- **确认派发范围**　勾选只影响批量设置。审批覆盖整个契约，按钮上的人数就是待派发总数。只想执行一部分时，请让主智能体先修改契约并重新展示。
- **检查变更**　提交前可筛选「仅看已调整」。卡片有效期为 15 分钟，重新生成会让旧卡片失效。若宿主无法回传，卡片会提供可复制到当前对话的审批消息。
- **处理失败**　已完成的成员不会自动重跑。可以要求「查看当前契约回执，只为未完成项重新拟定契约」。如果审批后有人改动了目标文件，先核对差异再重新审批。

## 多人审批

32 人起默认显示全员视图。颜色对应模型，点开成员可检查任务、文件和推理强度。切换到「明细」后可以跨页勾选或直接调整单人设置。

下面的示例包含 128 个任务，契约并发上限为 16。实际同时运行的人数还受当前会话空闲名额限制，其余任务排队。两张截图均使用模拟项目数据。

![128 人全员视图，四种模型按颜色区分](docs/review-128.png)

## 派发与验收

1. 主会话检查当前项目，在 `.codex/contracts/` 写入契约正文和分工清单，展示审批卡片后结束本轮。
2. 用户确认后，主会话按可用名额调用 `collaboration.spawn_agent`。插件不会另起 Codex 命令行会话。每批发完就结束本轮，不使用 Shell 或轮询等待。
3. 收到子智能体完成通知后，主会话登记回执，有空位就继续派发。交付文件暂存在 `work/contract-<id>-<短码>/<成员>/`。
4. 收齐成功和失败回执后，合并工具校验原始文件快照，按成员发布成功的修改。主会话核对差异，执行契约中的验收命令，报告失败项和未验证项。

详见[契约格式与工作流程](plugins/codex-subcontract/skills/contract-mode/SKILL.md)。本地 MCP 服务提供 `review_contract`、`decide_contract`、`advance_contract`、`contract_status` 和 `merge_contract` 五个工具。它通过标准输入输出通信，无需监听本地 HTTP 端口。

## 权限与兼容性

> [!WARNING]
> 子智能体使用 `fork_turns="none"`，不继承主会话历史，但仍具备宿主授予的工具权限。分工清单约束合并范围，无法强制阻止子智能体绕过暂存目录直接写盘。请保留重要改动的备份，避免把凭据写入契约。

- 界面按 [MCP Apps 规范](https://developers.openai.com/apps-sdk/build/chatgpt-ui/) 提供。宿主未声明支持时，插件尝试使用对话内兼容卡片。两种路径的消息回传已在模拟宿主中验证，具体客户端的展示和确认方式可能不同。
- 仅支持 UTF-8 普通文本，单文件最高 2 MiB，输入总计最高 64 MiB。审批校验码绑定项目、会话和快照，不承担身份认证。各成员单独发布，多人修改不具备全局事务。
- 在目标项目中注意排除 `.codex/contracts/` 和 `work/contract-*/`，避免将本地审批记录和暂存副本提交到版本库。

## 更新与卸载

从 GitHub 安装的用户可刷新插件市场，再安装当前版本。

```powershell
codex.exe plugin marketplace upgrade subcontract-local
codex.exe plugin add codex-subcontract@subcontract-local
```

卸载插件和对应市场。

```powershell
codex.exe plugin remove codex-subcontract@subcontract-local
codex.exe plugin marketplace remove subcontract-local
```

卸载不会修改用户级实验设置。若此前专为此插件启用了消息唤醒，可运行 `codex.exe features disable wake_on_agent_messages`。

## 开发与测试

本地开发时，在仓库根目录将安装步骤的第一条命令替换为 `codex.exe plugin marketplace add .`。同名市场已存在时，先确认它指向哪个来源，避免混用本地副本和 GitHub 副本。

| 命令 | 验证内容 | 环境 |
| --- | --- | --- |
| `npm test` | 审批绑定、过期、重复派发、文件冲突、部分失败、128 人队列 | Node.js |
| `npm run test:wake` | 父回合结束、原生子任务完成、父回合恢复、模型与强度、交付合并 | Python、Codex |
| `npm run test:ui` | 两种卡片的 10、40、128 人交互与消息回传，截图写入 `review-screens/` | Python、Playwright、Chrome |

唤醒测试在临时目录启动独立的 Codex 测试进程，使用本地固定响应，不请求在线模型。界面测试使用模拟宿主，不会派发真实开发任务。

## 许可

流程和图标参考 [dsh-subcontract](https://github.com/ahao0150/dsh-subcontract)。本项目使用 [MIT 许可](LICENSE)。
