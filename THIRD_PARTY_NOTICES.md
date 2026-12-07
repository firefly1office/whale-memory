# 第三方声明

whale-memory 自身的许可见根目录的 [LICENSE](LICENSE)（MIT）。这个文件登记从别的项目取来的东西，分两类：

- **取了代码或直接移植**：附上完整的许可文本。许可证要求这样做，也让每个用这个包的人知道来源。
- **只参考了做法，没有取代码**：列出来是为了让来源查得清。许可证不要求，是我们自己的规矩。

## 取了代码或直接移植

### Agent Chat

来源为 Agent Chat v2.5.59 的 `src/platform-layered-memory.js`。源仓库无 LICENSE 文件，许可按其 package.json 的 license 字段。

`evidence-windows.js` 移植了定位、合并和优先选择证据窗口的代码，使用本库的查询词、字符预算和返回字段。召回轨迹的落选原因、预算只缩证据、对话已有内容去重，以及候选的未确认标记，以及事实来源分级和群成员发言的跨房间边界，均参考其做法重新实现。

```
MIT License

Copyright (c) Kondius

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

### incident-ledger

- 来源：<https://github.com/MaqAnquor/incident-ledger>，提交 `9d33030`（MIT）
- 用在哪：`packages/core/lib/audit.js` 里的哈希链（`GENESIS`、`seal`、`verifyChain`、`chainHead`、`lastSeal`），由它的 `incident_ledger/ledger.py` 移植而来，Python 改写成 JavaScript。
- 改了什么：
  - 存储从 SQLite 改成只追加的 JSONL，每行多带 `prev` 和 `hash` 两个字段。
  - 封印的内容从「一次推理的完整记录」换成审计行的六个字段（`at`、`actor`、`action`、`ids`、`note`、`prev`）。
  - 没有封印的旧行不上链，但照常读、照常算合格。
  - Merkle 检查点和包含证明没有移植，只用「链尾 + 留存比对」。
- 验证它的测试：`tests/audit-chain.test.mjs`。

```
MIT License

Copyright (c) 2026 Abhijeet Verma

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## 只参考了做法，没有取代码

这一类只看过项目的 README，源码没有打开过，也没有复制任何一行；实现是照 README 里描述的做法自己写的。

| 项目 | 许可证 | 参考了什么 | 用在哪 |
|---|---|---|---|
| [SuperLocalMemory](https://github.com/qualixar/superlocalmemory) | AGPL-3.0-or-later | README 里的按客户端选择工具集 | `packages/core/bin/whale-memory-mcp.mjs` 精简档 |
| [Mnemosyne](https://github.com/mnemosyne-oss/mnemosyne) | MIT | README 里的变更前预览 | `packages/core/lib/self-experience.js`、`packages/core/lib/seal-events.js` 及 CLI、MCP 封存入口 |
| [aiduMEI](https://github.com/monkey2jack/aiduMEI) | MIT | 同一个工具用同样的参数连续失败时，在回执里提醒。它的做法是拦下，这里只提醒。另参考 README 的最近宿主写入时间，在已认证 HTTP 指标中记录本实例的新增经历时间 | `packages/core/bin/whale-memory-mcp.mjs`、`packages/core/bin/whale-memory-serve.mjs` |

AGPL、自定义许可和没有许可证的项目，源码没有下载过，也没有打开过。
