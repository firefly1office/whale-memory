whale-desk 书桌 MCP · 一键接入
================================

先装 Node.js 24 LTS：https://nodejs.org/
运行前请完全退出 Claude Desktop、Cursor 等客户端（托盘里的也退出）。

Windows：双击「Windows-双击运行.cmd」
macOS：双击「macOS-双击运行.command」（被拦就右键 > 打开）
Linux：在本目录运行  node setup.mjs

它会：
  1. 把书桌装到  ~/.whale-memory/desk-app（不用管理员权限）
  2. 用临时目录试启动一次，确认能用（不碰你的书桌数据）
  3. 登记到本机已装的 Claude Desktop、Claude Code、Cursor、Windsurf、Codex CLI
     改配置前先备份成 .bak-whale-desk-时间；已有的 whale-desk 只要不是指向这次安装的位置，
     就不会被替换（确实要替换，运行 node setup.mjs --force）
  4. 其他客户端（Cherry Studio、LM Studio 等）：把 ~/.whale-memory/desk-app/mcp-config.json
     里的内容填进它的 MCP 设置；VS Code 的配置用 "servers" 而不是 "mcpServers"

完成后重新打开客户端，对它说「看看书桌现在的状态」试试。
书桌数据在 ~/.whale-memory/desk。
两个客户端同时首次打开同一目录只会建一张书桌。第二个服务会提示占用并退出。
升级或删掉旧版 Node.js 后，重新运行一次本脚本。
撤销登记：node setup.mjs --remove（只撤指向这次安装的那项；数据和程序都留着）
Windows 用户目录路径里含 % 的，自动登记 Claude Code / Codex 可能失败，按提示手动运行即可。
带注释或尾逗号的配置文件不会自动修改，会提示你手动加。

MCP 客户端能看到它请求的标题和正文，请用你信任的客户端。

许可：AGPL-3.0-only。全文在旁边的 LICENSE 里，版权说明在 NOTICE 里，都能用记事本打开。
源码：https://github.com/firefly1office/whale-memory/tree/main/packages/desk


whale-desk MCP · one-click setup
--------------------------------
Install Node.js 24 LTS first: https://nodejs.org/  Fully quit your MCP clients before running.
Windows: double-click "Windows-双击运行.cmd". macOS: double-click "macOS-双击运行.command"
(if blocked: right-click > Open). Linux: run  node setup.mjs  in this folder.

It installs whale-desk into ~/.whale-memory/desk-app, test-starts it against a temporary folder,
and registers it with Claude Desktop, Claude Code, Cursor, Windsurf and Codex CLI when found.
Configs are backed up first; a "whale-desk" entry that does not point to this install is kept (--force replaces it).
For other clients, copy the entry from ~/.whale-memory/desk-app/mcp-config.json
(VS Code uses "servers" instead of "mcpServers"). Restart your client afterwards.
If two clients first open the same directory together, only one desk is created.
The second MCP server reports that the desk is in use and exits.
Rerun after upgrading or removing a Node.js version.
Undo: node setup.mjs --remove (only the entry pointing to this install; keeps data and program).

License: AGPL-3.0-only. The full text is in LICENSE and the copyright notice is in NOTICE, next to this file.
Source: https://github.com/firefly1office/whale-memory/tree/main/packages/desk
