"""then-later 的最小 Python 封装（单文件、零第三方依赖）。

它**不重写库**：每个动作都变成一次
`node adapters/cli/memory-cli.mjs <命令> ... --data <数据根>` 子进程，
CLI 把结果以 JSON 打到 stdout，这里解析成 dict。

契约以 `docs/contract-v1-zh.md`（1.0）为准。这个封装只做"传话"，不自己发明语义：

* CLI 无法启动、超时或未返回对应命令的 JSON 回执时抛出 ``ThenLaterError``。
* CLI 打出 ``{"ok": false, "error": "..."}`` 时**原样返回**、不抛——CLI 的顶层 catch 对参数错误也用这个形状
  （空正文、负数 ``--limit`` 都是 ``ok: false``），业务错误（目标不存在等）同样如此。
  调用方一律先看 ``ok``；
* 参数名与 CLI 一致（``--as-of`` 这种用 ``as_of=`` 传）。

用法::

    from then_later import ThenLater

    mem = ThenLater('/path/to/data-root')   # 库在 <数据根>/plugin-data/biomimetic-memory
    made = mem.write('今天把柜子修好了', weight='important')
    hits = mem.recall('柜子', limit=3)
    mem.revise(made['id'], '后来把手也装上了')
    mem.seal(made['id'], note='先不提这件事')

环境变量（都可选）：``THEN_LATER_CLI`` 指到 ``memory-cli.mjs``；``THEN_LATER_NODE`` 指到 node 可执行文件；
``THEN_LATER_LANG`` 给 ``zh`` / ``en``（只影响标签，不改数据）。

只依赖 CPython 3.8+ 标准库（subprocess / json / shutil / os / pathlib / typing）。
"""

from __future__ import annotations

import json
import os
import shutil
import subprocess
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Union

__all__ = ["ThenLater", "ThenLaterError", "default_cli_path", "available"]

#: 本文件所在目录（adapters/python）往上两级就是仓库根
_HERE = Path(__file__).resolve().parent
_REPO_ROOT = _HERE.parent.parent


class ThenLaterError(RuntimeError):
    """CLI 跑失败、或输出不是 JSON。不是"业务错误"——业务错误走返回值 ``{ok: false}``。"""

    def __init__(self, message: str, *, command: Sequence[str] = (), returncode: Optional[int] = None,
                 stderr: str = "", stdout: str = "") -> None:
        super().__init__(message)
        self.command: List[str] = list(command)
        self.returncode = returncode
        self.stderr = stderr
        self.stdout = stdout


def _read_env(name: str, env: Optional[Dict[str, str]] = None) -> Optional[str]:
    """读环境变量：先看 ``THEN_LATER_*``，没设或是空的再看以前的 ``WHALE_*``。旧名字一直认。"""
    source = os.environ if env is None else env
    value = source.get("THEN_LATER_" + name)
    return value if value and value.strip() else source.get("WHALE_" + name)


def _env_data_dir(env: Optional[Dict[str, str]] = None) -> Optional[str]:
    """环境变量里写的数据根。新旧两个名字都设了、指的又不是同一个目录，就抛错请人留一个：猜错了会写进另一个库。"""
    source = os.environ if env is None else env
    now, before = (source.get(prefix + "DATA_DIR") or "" for prefix in ("THEN_LATER_", "WHALE_"))
    if now.strip() and before.strip() and Path(now).expanduser().resolve() != Path(before).expanduser().resolve():
        raise ThenLaterError(f"THEN_LATER_DATA_DIR ({now}) and its old name WHALE_DATA_DIR ({before}) point to different directories."
                             " Keep the one you mean and unset the other."
                             f"（THEN_LATER_DATA_DIR（{now}）和它以前的名字 WHALE_DATA_DIR（{before}）指的不是同一个目录。留下要用的那个，去掉另一个。）")
    return _read_env("DATA_DIR", env)


def default_cli_path() -> Optional[Path]:
    """找 CLI：环境变量 THEN_LATER_CLI 优先，其次按本文件位置推（仓库里的 adapters/cli）。"""
    env = _read_env("CLI")
    if env:
        return Path(env).expanduser()
    candidate = _REPO_ROOT / "adapters" / "cli" / "memory-cli.mjs"
    return candidate if candidate.is_file() else None


def _default_node() -> Optional[str]:
    env = _read_env("NODE")
    if env:
        return env
    return shutil.which("node")


def available() -> bool:
    """这个环境跑不跑得起来：找得到 node、也找得到 CLI 才算。"""
    node = _default_node()
    cli = default_cli_path()
    return bool(node) and bool(cli) and Path(str(cli)).is_file()


def _flag_name(name: str) -> str:
    return "--" + name.replace("_", "-")


def _flag_value(value: Any) -> Optional[str]:
    if value is None:
        return None
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, (list, tuple)):
        return ",".join(str(v) for v in value)
    return str(value)


def _valid_receipt(command: str, reply: Any, status: int) -> bool:
    if not isinstance(reply, dict) or "usage" in reply:
        return False
    if reply.get("ok") is False:
        return isinstance(reply.get("error"), str) or (command == "doctor" and isinstance(reply.get("checks"), list))
    if status != 0:
        return False
    # 这两个查询按匹配状态返回，没有 ok 字段。
    if command == "detail":
        return reply.get("status") in ("unmatched", "related", "ambiguous", "supported") and isinstance(reply.get("candidates"), list)
    if command == "recall-dual":
        return reply.get("status") in ("unmatched", "related") and isinstance(reply.get("items"), list)
    if reply.get("ok") is not True:
        return False
    if command in ("seal", "unseal", "revise") and reply.get("storeStale") is True:
        return True
    if command in ("write", "revise", "seal", "unseal"):
        if not isinstance(reply.get("id"), str) or not reply["id"]:
            return False
        if command in ("seal", "unseal"):
            return reply.get("sealed") is (command == "seal")
        return isinstance(reply.get("at"), str)
    if command in ("read", "recall", "changed", "memory-layers"):
        return isinstance(reply.get("items"), list)
    if command == "book":
        return isinstance(reply.get("file"), str) or isinstance(reply.get("markdown"), str)
    fields = {"doctor": ("checks", list), "link": ("noop", bool), "unfinished": ("choice", str),
              "recap": ("text", str), "export": ("dir", str), "import": ("restoreTo", str)}
    if command in fields:
        key, kind = fields[command]
        return isinstance(reply.get(key), kind)
    return len(reply) > 1


class ThenLater:
    """一个数据根上的记忆库。只搬数据，不做缓存——每次调用都问一次 CLI。"""

    def __init__(self, data_root: Optional[Union[str, "os.PathLike[str]"]] = None, *, node: Optional[str] = None,
                 cli: Optional[Union[str, "os.PathLike[str]"]] = None, lang: Optional[str] = None,
                 timeout: float = 60.0, env: Optional[Dict[str, str]] = None) -> None:
        if data_root is None:
            data_root = _env_data_dir(env) or "data"
        if not os.fspath(data_root).strip():
            raise ValueError("Data root cannot be blank（数据根目录不能是空白）")
        self.data_root = Path(data_root).expanduser().resolve()
        self.node = node or _default_node()
        if not self.node:
            raise ThenLaterError("找不到 node 可执行文件：设 THEN_LATER_NODE 或把 node 放进 PATH")
        cli_path = Path(cli).expanduser() if cli else default_cli_path()
        if not cli_path or not Path(cli_path).is_file():
            raise ThenLaterError("找不到 memory-cli.mjs：设 THEN_LATER_CLI 指到它（仓库里的 adapters/cli/memory-cli.mjs）")
        self.cli = Path(cli_path).resolve()
        self.lang = lang
        self.timeout = timeout
        self._env = dict(os.environ if env is None else env)

    # ---------------------------------------------------------------- 底层

    @property
    def memory_dir(self) -> Path:
        """库真正的目录（CLI 的数据根下面这一层）。只读了解用，库不会替你建。"""
        return self.data_root / "plugin-data" / "biomimetic-memory"

    def run(self, command: str, *positional: str, sub: Optional[str] = None, **flags: Any) -> Dict[str, Any]:
        """跑一条 CLI 命令，把 stdout 的 JSON 解析成 dict。

        ``sub`` 是 chapter / unsaid / prompt / settings 这类子命令。``flags`` 的键会变成 ``--key=value``
        （下划线换连字符；``None`` 不传，布尔值传 ``"true"`` 或 ``"false"``）。
        """
        argv: List[str] = [str(self.node), str(self.cli), command]
        if sub is not None:
            argv.append(str(sub))
        argv.extend(str(x) for x in positional)
        for key, value in flags.items():
            rendered = _flag_value(value)
            if rendered is None:
                continue
            argv.append(_flag_name(key) + "=" + rendered)
        argv.append("--data=" + str(self.data_root))
        if self.lang:
            argv.append("--lang=" + self.lang)

        try:
            result = subprocess.run(
                argv,
                capture_output=True,
                timeout=self.timeout,
                env=self._env,
            )
        except subprocess.TimeoutExpired:
            raise ThenLaterError("memory-cli timed out.（memory-cli 执行超时。）") from None
        except (OSError, ValueError):
            raise ThenLaterError("Could not start memory-cli.（无法启动 memory-cli。）") from None
        try:
            parsed = json.loads(result.stdout.decode("utf-8"))
        except (UnicodeError, ValueError):
            parsed = None
        if not _valid_receipt(command, parsed, result.returncode):
            # 命令行、标准输出和错误输出都可能含正文。
            raise ThenLaterError(
                "Invalid memory-cli JSON receipt（没有收到约定的 JSON 回执）",
                returncode=result.returncode,
            )
        return parsed

    # ---------------------------------------------------------------- 常用动作（与契约的六个动作一一对应）

    def write(self, text: str, **fields: Any) -> Dict[str, Any]:
        """写一条经历（§3.1）。返回 ``{ok, id, at, refs?}``；参数非法（空正文等）返回 ``{ok: false, error}``。"""
        return self.run("write", text=text, **fields)

    def recall(self, query: str = "", *, limit: int = 3, **opts: Any) -> Dict[str, Any]:
        """召回（§3.3）。空 query = 最近 N 条。"""
        return self.run("recall", query=query, limit=limit, **opts)

    def read(self, **opts: Any) -> Dict[str, Any]:
        """读列表（§3.2）。``as_of`` 翻回那天；``id`` 只看一条；``sealed=True`` 连封存的一起列。"""
        return self.run("read", **opts)

    def detail(self, query: str, **opts: Any) -> Dict[str, Any]:
        return self.run("detail", query=query, **opts)

    def revise(self, exp_id: str, thought: str, **opts: Any) -> Dict[str, Any]:
        """改主意（§3.5）：只追加一条后记，``then`` 不动。找不到目标时返回 ``{ok: false}``。"""
        return self.run("revise", id=exp_id, thought=thought, **opts)

    def seal(self, exp_id: str, *, note: str = "") -> Dict[str, Any]:
        """封存（§3.4）：不删除任何东西；重复封存是 noop。"""
        return self.run("seal", id=exp_id, note=note)

    def unseal(self, exp_id: str) -> Dict[str, Any]:
        return self.run("unseal", id=exp_id)

    def unfinished(self, exp_id: str, state: str, *, note: str = "") -> Dict[str, Any]:
        return self.run("unfinished", id=exp_id, state=state, note=note)

    def link(self, from_id: str, to_id: str, reason: str) -> Dict[str, Any]:
        # ``from`` 是 Python 关键字，只能走 dict 展开
        return self.run("link", **{"from": from_id, "to": to_id, "reason": reason})

    def recap(self, days: int = 7, **opts: Any) -> Dict[str, Any]:
        return self.run("recap", days=days, **opts)

    def book(self, **opts: Any) -> Dict[str, Any]:
        """展示型导出（§3.6）：默认不写封存正文。给了 ``out`` 就落盘并只返回路径。"""
        return self.run("book", **opts)

    def changed(self, days: int = 7, **opts: Any) -> Dict[str, Any]:
        return self.run("changed", days=days, **opts)

    def doctor(self) -> Dict[str, Any]:
        return self.run("doctor")

    def export_archive(self, out_dir: Union[str, "os.PathLike[str]"]) -> Dict[str, Any]:
        return self.run("export", out=str(out_dir))

    def import_archive(self, from_dir: Union[str, "os.PathLike[str]"]) -> Dict[str, Any]:
        return self.run("import", **{"from": str(from_dir)})