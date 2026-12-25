# 第三方声明

仓库默认采用 [MIT](LICENSE)，记忆核心和记忆 MCP 服务都在内。留白书桌（`packages/desk`，含 `whale-desk-mcp`）单独采用 [AGPL-3.0-only](packages/desk/LICENSE)，范围见[书桌声明](packages/desk/NOTICE)。

下文按来源和用途列出第三方代码、设计参考和评测数据。

- **取了代码或直接移植**：附上完整的许可文本。许可证要求这样做，也让每个用这个包的人知道来源。
- **只参考了做法，没有取代码**：列出来是为了让来源查得清。许可证不要求，是我们自己的规矩。
- **仅用于外部评测的数据集**：不随仓库分发，写明来源、许可和评测方法。测试样例里有一句便签跟其中一个数据集相同，也写在下面。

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

### LongMemEval

- 来源：<https://github.com/xiaowu0162/LongMemEval>（MIT）。
- 用在哪：`tools/lib/longmemeval-metrics.mjs` 的 `dcg`、`ndcgAny`、`evaluateRetrieval`，从官方 `src/retrieval/eval_utils.py` 的同名公式移植；`tools/lib/longmemeval-corpus.mjs` 的会话正文和 `answer`/`noans` 处理对应官方 `process_item_flat_index`。
- 改了什么：Python/NumPy 改写为无依赖 JavaScript；输出从位置参数元组改为带指标名的对象。公式、k 截断和理想 DCG 口径不变。
- 端到端问答评测（`tools/eval-e2e.mjs`）：`tools/e2e-prompts/longmemeval-reader.txt` 逐字取自官方 `src/generation/run_generation.py` 的作答模板（cot 版），`longmemeval-judge-*.txt` 五份逐字取自官方 `src/evaluation/evaluate_qa.py` 的判卷模板；`tools/e2e-prompts/locomo-judge-default.txt` 是其中默认判卷模板，只把 `{}` 换成具名占位。会话序列化照官方脚本的 Python `json.dumps` 默认输出重写。
- 数据集不随仓库分发。报告只记录本地数据文件的 SHA-256 和聚合指标。
- 验证它的测试：`tests/eval-longmemeval.test.mjs`、`tests/eval-e2e.test.mjs`。

```
MIT License

Copyright (c) 2024 Di Wu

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

## 只参考公开算法说明，没有取代码

### Snowball English（Porter2）

- 来源：Snowball 项目公开的 English stemmer 算法说明，许可证为 BSD-3-Clause。
- 用在哪：`packages/core/lib/english-stem.js`。按公开算法步骤独立编写，没有复制 Snowball 参考实现代码。
- 开发时用公开词表 `voc.txt` / `output.txt` 做全量对照；词表不随仓库分发，仓库内只保留代表性输入和输出作为测试。
- 不规则动词表和英文功能词表是本项目整理的，不是 Snowball 附带的数据。

## 只参考了做法，没有取代码

这一类没有复制任何一行；实现是照 README 里描述的做法自己写的。

| 项目 | 许可证 | 参考了什么 | 用在哪 |
|---|---|---|---|
| [SuperLocalMemory](https://github.com/qualixar/superlocalmemory) | AGPL-3.0-or-later | README 里的按客户端选择工具集 | `packages/core/bin/whale-memory-mcp.mjs` 精简档 |
| [Mnemosyne](https://github.com/mnemosyne-oss/mnemosyne) | MIT | README 里的变更前预览 | `packages/core/lib/self-experience.js`、`packages/core/lib/seal-events.js` 及 CLI、MCP 封存入口 |
| [aiduMEI](https://github.com/monkey2jack/aiduMEI) | MIT | 同一个工具用同样的参数连续失败时，在回执里提醒。它的做法是拦下，这里只提醒。另参考 README 的最近宿主写入时间，在已认证 HTTP 指标中记录本实例的新增经历时间 | `packages/core/bin/whale-memory-mcp.mjs`、`packages/core/bin/whale-memory-serve.mjs` |

AGPL、自定义许可和没有许可证的项目：只借想法，一行代码都没有复制。

## 仅用于外部评测的数据集

### LoCoMo

- 来源：<https://github.com/snap-research/locomo>，数据许可证为 **CC BY-NC 4.0**。
- 用在哪：`tools/eval-locomo.mjs` 的会话召回评测；题型编号对照官方 `evaluation.py`，指标实现复用本仓库的 LongMemEval 指标函数，没有移植 LoCoMo 的作答评分代码。`tools/eval-e2e.mjs` 的端到端问答评测在运行时把它转成 LongMemEval 形状再作答、判卷：第 5 类的判卷提示是本项目写的，第 1–4 类用 LongMemEval 官方的默认判卷模板（见上面 LongMemEval 一节），同样没有移植 LoCoMo 的评分代码。
- 数据只用于内部评测，不随仓库分发，也不进入测试夹具。测试使用自行编写的虚构 LoCoMo 格式数据；结果 JSON 和报告只保存输入文件名、字节数、SHA-256 与聚合统计。
- 许可证全文：<https://creativecommons.org/licenses/by-nc/4.0/legalcode>。
- 验证它的测试：`tests/eval-locomo.test.mjs`、`tests/eval-e2e.test.mjs`。

### pa-mem-bench

- 来源：<https://github.com/Tobi1chi/pa-mem-bench>（MIT）。
- 用在哪：`tools/eval-pa-mem-bench.mjs` 读取它的 `seedFacts` / `cases` 数据格式和本地数据，做中文事实召回评测。
- 没有移植它的评测代码。完整数据集由使用者在本地提供，结果只保留聚合指标、文件名、字节数和 SHA-256。
- `tests/eval-pa-mem-bench.test.mjs` 用小型中文样例验证评测程序。其中一条当日便签跟上游题库里的一句相同，下面附上游的许可声明。

```
MIT License

Copyright (c) 2026 pa-mem contributors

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
