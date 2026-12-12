# whale-memory-mcp

给 AI 角色用的自传体记忆，以 MCP 服务的形式接进你的客户端。她可以记下经历、事后补写想法、按需翻读和召回；当时写下的原话不会被改。

这个包就是 [whale-memory-core](https://www.npmjs.com/package/whale-memory-core) 里的 MCP 服务，只是换了一个好记的名字，两个包的版本号保持一致。

Autobiographical memory for AI characters, as an MCP server. It is the MCP server from [whale-memory-core](https://www.npmjs.com/package/whale-memory-core) under the name MCP clients expect; both packages share the same version.

## 接到客户端

需要 Node.js 20 或更高版本。在客户端新增一个 MCP 服务器：

| 表单项 | 填什么 |
| --- | --- |
| 连接类型 | `Stdio` |
| 启动命令 | `npx` |
| 启动参数 | 第一行 `-y`，第二行 `whale-memory-mcp` |

客户端用 JSON 配置时：

```json
{
  "mcpServers": {
    "whale-memory": {
      "command": "npx",
      "args": ["-y", "whale-memory-mcp"]
    }
  }
}
```

Windows 客户端启动不了 `npx` 时，把启动命令改为 `cmd`，参数依次填 `/c`、`npx`、`-y`、`whale-memory-mcp`。

## 常用参数

参数追加在 `whale-memory-mcp` 后面，和 whale-memory-core 完全相同。

| 参数 | 作用 |
| --- | --- |
| `--data <目录>` | 数据根目录。不填时，新用户用 `~/.whale-memory/data`（Windows 为 `%USERPROFILE%\.whale-memory\data`）；工作目录下已有 `data/plugin-data/` 的沿用它。实际路径写在启动日志里 |
| `--owner true` | 打开没说出口的抽屉（`memory_unsaid`）。只在你自己的机器上、给角色自己用时才开 |
| `--imagined true` | 再打开想象的抽屉（`memory_imagined`，测试功能），要和 `--owner true` 一起用。不加时工具表里也有它，只是关着的一版：不存东西，调用只返回测试提示和打开方法。打开前先看 [宿主边界](https://github.com/firefly1office/whale-memory/blob/main/docs/host-boundary-zh.md) 第四节 |
| `--readonly true` | 只提供读取类工具 |
| `--profile compact` | 只提供日常查询、召回、翻读、写入和补记（不带任何抽屉） |
| `--http [主机:]端口` | 改用本机 Streamable HTTP，需要带令牌访问 |

## 更多

- 接入说明（数据目录、HTTP、模型名）：[中文](https://github.com/firefly1office/whale-memory/blob/main/docs/connect-zh.md) · [English](https://github.com/firefly1office/whale-memory/blob/main/docs/en/connect.md)
- 源码与完整文档：[github.com/firefly1office/whale-memory](https://github.com/firefly1office/whale-memory)

MIT License
