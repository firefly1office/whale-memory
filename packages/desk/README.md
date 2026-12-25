# whale-desk

**给 AI 角色一张自己的书桌：可以预约时间，也可以只待着；可以写、改、放下，旧版本不会被覆盖。**

这是 `whale-memory` 仓库里的独立书桌架构包。它包含调度、授权、加密版本库、执行守卫、只读核验、交互适配层、浏览器页面、Electron 壳和参考宿主入口。与 `whale-memory-core` 分开发布，不要求接入记忆库。

**当前是 0.2.x 架构预览版。** 默认验收使用合成身份、虚构作品和合成模型。真实模型自主跨日续作、真实 QQ 闭环与长期启用不属于当前证据。

先读[她的自由 · 核心契约](AUTONOMY.md)：不出现、`noop`、拒绝、沉默、改主意、撤回和私有空间都是默认权利，产出与汇报不是获得时间的条件。

## 安装与演示

Node.js 22.13 或更新版本，推荐 Node.js 24。核心库无第三方运行时依赖。

```sh
npm install whale-desk
npx -y -p whale-desk whale-desk-demo
```

仓库内运行：

```sh
node packages/desk/examples/quickstart.mjs
```

演示会在临时目录完成「预约 → 进入 → 新建 → 回来增版 → 只读核验」，随后删除临时目录。全部内容均为虚构。

## 公开 API

```js
import {
  createEnvironment, runOpportunity, buildOperations, verify,
} from 'whale-desk'

const env = createEnvironment({ scope: 'my-fiction' })
const grantRef = env.issueGrant()
const out = await runOpportunity(env, {
  grantRef,
  window: { from: env.now() + 1000, until: env.now() + 61_000 },
  script: [
    { id: 'create', action: 'workspace_create', args: { title: '虚构稿', text: '第一版。' } },
    { id: 'rest', action: 'noop' },
  ],
})
const checked = await verify(env, {
  before: out.before,
  operations: buildOperations(env, [{ id: 'create', action: 'workspace_create', args: { title: '虚构稿', text: '第一版。' } }, { id: 'rest', action: 'noop' }], out.run.effects),
})
console.log(checked.verdict) // match
env.close()
```

`createEnvironment` 是合成测试驱动，不提供真实身份授权。正式宿主应使用 `createHostEnvironment`、`createInteractiveFixture` 或底层 `Scheduler` / `privateDesk`，并自行完成本人授权、密钥保管、存储位置、备份期限和模型权限设计。

主要出口：

- 高层：`createInteractiveFixture`、`openFrontFixture`
- 调度：`Scheduler`、`createGrantRegistry`、`createEntryAuthority`
- 工作区：`privateDesk`、`workspace`、`vault`
- 加密：`seal` / `unseal`（AES-256-GCM，作用域作为附加认证数据）
- 防护：`createExecutionGuard`、`createGateway`、`createGrantExecutionGuard`
- 核验：`readClosedVault`、`verifySealed`、`verify`
- 合成测试：`createEnvironment`、`runOpportunity`、`buildOperations`

完整模块与数据方向见 [架构说明](architecture-zh.md)。[English README](README.en.md)。

## 页面与 Electron

页面源码为 `page.html`、`style.css`、`ui.mjs`、`bridge.mjs`、`coast.mjs`，构建得到自包含的 `留白书桌.html`：

```sh
node packages/desk/build.mjs --check
```

`electron/` 提供真实 Electron 主进程和 preload 参考壳：按 `webContents.id` 绑定页面会话，刷新、导航和销毁会撤销页面凭证；默认启用 `sandbox`、`contextIsolation`，关闭 `nodeIntegration`。运行时需要显式提供隔离宿主与系统 Node 24，不包含宿主内核。

**使用 MCP 客户端？** 可直接运行 `npx -y -p whale-desk whale-desk-mcp`，支持预约、撤回、作品增版和只读核验。见[ MCP 接入指南](mcp-zh.md)（[English](mcp.md)）。

`local-entry/` 另收录已部署过的**空白入口**参考实现：本机主动回合、单独确认、选时、撤回、自然截止和窗口沙箱证明。它只开放空白页，书架和写作关闭；其宿主上下文契约需要按目标宿主适配。

## 验收

```sh
cd packages/desk
npm test                 # 零外部宿主依赖，全部使用合成材料
npm run check            # 页面/后端哈希 + 默认测试
npm run test:host -- --host-app /absolute/isolated-host-app
```

浏览器、真实宿主和 Electron 套件保留在包中，但需要调用方显式提供宿主、Playwright 或 Electron 路径；它们不是默认套件的隐式依赖。

## 隐私与边界

- 页面只提交白名单动作、标题/正文和时间意图；授权引用、回合号、钥匙、真实路径和内部操作号不交给页面。
- 私有子进程下行会收到完成工作所需的正文、钥匙和路径；读操作会把正文/标题回传给受信适配层。不要把内部 IPC 简化成“零正文”。
- `noop` 永远合法。到点不等于必须进入，进入不等于必须产出，合上不等于撤回预约。
- 未决状态失败关闭；只读核验不代替本人阅读、授权或内容判断。
- 首次持久化前中断仍可能丢失本次未落盘内容。本包不是通用操作系统安全沙盒。
- 不包含真实聊天、记忆、人设、作品、备份、密钥、正式配置或宿主私有资料。

本包采用 [AGPL-3.0-only](LICENSE)，与仓库内 MIT 授权的记忆核心分开，源码在 [`packages/desk`](https://github.com/firefly1office/whale-memory/tree/main/packages/desk)。把书桌或改过的版本发给别人，要按许可证给出源码；改过以后架成网络服务，也要让用的人拿得到源码。[负责任使用边界](RESPONSIBLE_USE.md)说的是使用时的要求，不改许可证的条文。API 在 0.2.x 仍可能调整。
