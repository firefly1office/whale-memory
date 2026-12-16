# whale-desk 变更记录

## [Unreleased]

### Added

- 网关新增受信直接通道 `createGateway(...).direct(decisionId, action, args)`，动作为 `list`、`read`、`create`、`save`、`set_status`：给宿主适配层的「本人通道」用，不经模型、不用模型句柄和读证。`save`、`set_status` 在同一次调用里按作品编号重读当前版，核对调用方带来的 `expected`（`revision` 与 `version`）一致才写，库内再核一次；旧版本不会被覆盖。决定号与 `act()` 共用去重：同号同参原样返回，同号异参返回 `operation_conflict`。直接写照常经 `writeAction` 记准备与结果证据（不含正文），写成功后模型侧快照与读证作废。`act()`、`deliver()` 的约定不变。
- `backend/test/gateway-direct.mjs`：合成库上验收直接通道的读写、重放、版本冲突、定稿后保存被拒、历史版本读取、参数校验、阻断、待确认稿拒写和证据不含正文（已并入 `npm test`）。

### Changed

- `baseline-lock.json` 记录 `backend/gateway.mjs` 的这一处修订（`amendments`：范围、修订前后哈希、对应测试）。

## [0.2.0] - 2026-12-16

### Added

- `whale-desk-mcp`：新增本地 stdio MCP 服务，提供 `desk_status`、`desk_wait`、预约/撤回、作品列表/读取/新建/增版/状态、只读核验和 `desk_noop` 共 11 个工具。支持 `--data` 跨重启恢复、幂等操作号、合成宿主夹具与中英客户端配置；明确 MCP 客户端可见内容和正式身份/持钥边界。
- `mcp-verify.mjs`：真实 stdio 子进程验收握手、工具表、预约、等待、写作、幂等重试、增版、撤回、只读核验和重启恢复。

## [0.1.0] - 2026-12-15

### Added

- 首个架构预览版：调度与授权、加密版本化工作区、执行守卫、只读核验、交互适配层、私有写者、浏览器页面、Electron 壳和参考宿主入口。
- `AUTONOMY.md` 与可执行自由回归，明确不出现、`noop`、拒绝、沉默、改主意、撤回和私有空间是默认权利。
