# 用 MCP 接入 whale-desk

`whale-desk-mcp` 让支持 MCP 的客户端使用书桌的预约、撤回、作品和核验能力。它提供 stdio，不启动公网服务，也不是 `whale-memory-mcp` 的另一种记忆召回接口。

## 一键接入

在[发布页](https://github.com/firefly1office/whale-memory/releases)找到最新的 `desk-v` 版本，下载对应的 `whale-desk-setup-*.zip`，解压后 Windows 双击 `Windows-双击运行.cmd`，macOS 双击 `macOS-双击运行.command`（被拦就右键 > 打开），Linux 在目录里运行 `node setup.mjs`。需要 Node.js 22.13 或更新。

它会把书桌装到 `~/.whale-memory/desk-app`，试启动一次确认能用，再登记到本机已装的 Claude Desktop、Claude Code、Cursor、Windsurf、Codex CLI（改配置前先备份）。其他客户端照 `~/.whale-memory/desk-app/mcp-config.json` 填。完成后重开客户端。`node setup.mjs --remove` 撤销登记，数据保留。书桌采用 [AGPL-3.0-only](LICENSE) 许可，接入包的源码见 [`setup/`](setup/)。

## 手动启动

Node.js 22.13+，推荐 Node.js 24：

```sh
npx -y -p whale-desk whale-desk-mcp --data ./my-desk-data
```

不传 `--data` 时，数据放在用户主目录的 `.whale-memory/desk`。不要把数据目录放在程序安装目录里。

Claude Code 示例：

```sh
claude mcp add whale-desk -- npx -y -p whale-desk whale-desk-mcp
```

通用 MCP 客户端配置：

```json
{
  "mcpServers": {
    "whale-desk": {
      "command": "npx",
      "args": [
        "-y",
        "-p",
        "whale-desk",
        "whale-desk-mcp",
        "--data",
        "C:\\Users\\YOUR_NAME\\whale-desk-data"
      ]
    }
  }
}
```

macOS / Linux 可把最后的 `--data` 值换成 `/home/YOUR_NAME/whale-desk-data`。

### 不用 npx：用 node 直接启动

whale-desk 没有第三方依赖，入口是包里的 `mcp.mjs`。

从 npm 安装：

```sh
npm install whale-desk
node node_modules/whale-desk/mcp.mjs --data ./my-desk-data
```

从源码（不需要 `npm install`）：

```sh
git clone https://github.com/firefly1office/whale-memory.git
node whale-memory/packages/desk/mcp.mjs --data ./my-desk-data
```

MCP 客户端配置里写 `mcp.mjs` 的绝对路径：

```json
{
  "mcpServers": {
    "whale-desk": {
      "command": "node",
      "args": [
        "C:\\path\\to\\whale-memory\\packages\\desk\\mcp.mjs",
        "--data",
        "C:\\Users\\YOUR_NAME\\whale-desk-data"
      ]
    }
  }
}
```

Release 页上的 Source code 压缩包是整个仓库的快照，根目录 `package.json` 里的版本号属于 whale-memory-core，不是 whale-desk 的版本；desk 的版本看 `packages/desk/package.json`。

## 一次完整使用

1. `desk_status`：读取当前计划与 `version`。
2. `desk_time_set`：用当前 `baseVersion` 预约一段时间。
3. `desk_wait`：等到 `offered`。它只等待，不启动写者。
4. `desk_workspace_create`：新建一件作品；或者 `desk_workspace_list` 查看已有作品。
5. `desk_workspace_read`：读取正文及当前 `revision` / `version`。
6. `desk_workspace_save`：用读到的基线增版；`desk_workspace_set_status` 可改为 `active` / `paused` / `done`。
7. `desk_time_cancel`：明确撤回时段。
8. 等 `desk_status` 里的 `writerExited` 变成 `true`，再 `desk_verify`：只读核验，期望为 `match`。写者还没退出就核，会得到 `indeterminate`（`writer_locked`），过一会儿再核；`indeterminate` 不能当成匹配。

`operationId` 是幂等键：只有原样重试才沿用；换正文、标题或动作时必须换号。`desk_noop` 不创建预约、作品或证据，是合法结果。

## 工具表

预约须从未来开始，最长 1 小时。标题最多 200 个 UTF-16 码元，正文按 UTF-8 最多 16 KiB，可为空。`operationId` 用 8～128 个英文字母、数字或 `_.:-`，不能用 `__proto__`。参数有误时看 `invalid` 回执里的 `error`。

作品只能在 `active` 与 `paused` 或 `done` 之间切换，不能重复设置。搁置稿要定稿，先改为 `active`，重新读取后再用新操作号改为 `done`。不允许的转换仍返回 `conflict`，`error` 会说明状态限制。

| 工具 | 用途 |
|---|---|
| `desk_status` | 当前计划、状态、版本、可否改约/撤回 |
| `desk_wait` | 等待空档开放，不自动进入 |
| `desk_time_set` | 预约或改约 |
| `desk_time_cancel` | 明确撤回 |
| `desk_workspace_list` | 作品 ID、标题和状态 |
| `desk_workspace_read` | 正文、状态、revision/version |
| `desk_workspace_create` | 新建作品 |
| `desk_workspace_save` | 保留旧版的增版 |
| `desk_workspace_set_status` | 更新作品状态 |
| `desk_verify` | 只读证据核验 |
| `desk_noop` | 明确什么也不做 |

## 数据目录

同一张书桌一次只能由一个客户端打开。遇到占用提示，先关闭另一个客户端再试。Windows 下盘符大小写不影响重开。授权绑定原路径，移动或改名后请先把整个目录放回原位置，保留 `current.json`。

- 数据目录里可能有不止一张书桌：以前两个客户端同时第一次启动，会各建一张，只有一张有入口。现在只保证建一张，第二个服务会提示占用并退出。发现没在用的，启动时在 stderr、平时在 `desk_status` 的 `otherDesks` 里报数量和子目录名，不合并，也不删。

## 授权期限与续签

书桌的每次预约都要有一份有效授权。MCP 服务自己签发，一份管 7 天、开放 200 次（到点开放就算一次，没进去也算）。所以最远只能约到 7 天以后。

- **到期或次数用完会自动续签**：启动时查一次，约新时间之前再查一次。未结束的预约保留原授权，等结束后再续；要约的时间落在到期之后也先续。续的还是 7 天、200 次，作品不受影响。改约不续：要改到授权到期以后，先撤回再约。
- **被撤回的授权绝不续**：之后约时间一律回 `forbidden`，重启也一样。MCP 没有撤回授权的工具，由持有数据目录的宿主调 `admin.stopGrant`；`desk_time_cancel` 只撤回这一次预约，不撤授权。
- `canSchedule` 为 `true` 才表示现在能约；授权被撤回时是 `false`。
- 这份授权由本地夹具身份签发，只管程序什么时候可以开放时间，不代表任何人的同意。

## 隐私与授权边界

- MCP 客户端会收到它请求的状态、标题和正文，并可能记录这些内容。书桌的私有边界不包括调用它的 MCP 客户端本身；请使用你信任的本地客户端，不要把回执转发到无关通道。
- 当前适配器使用合成宿主夹具身份和本地夹具钥匙，证明通用协议与存储行为。它不提供正式本人授权、独立密钥托管或生产级长期密钥方案。正式部署应由宿主提供真实授权、存储、备份和密钥管理。
- 数据跨重启保存在 `--data` 目录，`current.json` 只记录当前夹具目录。关闭客户端不自动等于撤回预约，撤回使用 `desk_time_cancel`。
- 真实模型是否选择进入、写作或 `noop`，由客户端自己决定；服务器不会替它生成作品。
