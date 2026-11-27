"""whale_memory_http 的自查（零第三方依赖）。

跑法::

    python adapters/python/smoke_http.py

它在一个**临时目录**里起一次本机服务（whale-memory-serve），把 HTTP 客户端的每条路径都走一遍：
探活、写、召回、改主意、翻回那天、幂等、封存、体检、指标，外加几条反向检查
（不带令牌 401、空正文 400、封存不存在的 id 返回 ok:false）。
不碰任何真实数据；临时目录是它自己 mkdtemp 出来的，跑完只删它自己建的那个。

退出码：0 通过 / 1 有检查失败 / 2 环境不具备（没有 node，或找不到 whale-memory-serve.mjs）
"""

import json
import os
import shutil
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from whale_memory_http import WhaleMemoryHTTP, WhaleMemoryHTTPError  # noqa: E402

REPO_ROOT = Path(__file__).resolve().parent.parent.parent
ENTRY = REPO_ROOT / "packages" / "core" / "bin" / "whale-memory-serve.mjs"

FAILED = []
CHECKS = []


def check(label, condition, detail=""):
    CHECKS.append(label)
    if condition:
        print("  PASS  " + label)
    else:
        FAILED.append(label + ("：" + detail if detail else ""))
        print("  FAIL  " + label + ("：" + detail if detail else ""))
    return bool(condition)


def find_node():
    env = os.environ.get("WHALE_NODE")
    if env:
        return env
    return shutil.which("node")


def stop_process(proc):
    if proc is None:
        return
    try:
        if proc.poll() is None:
            proc.terminate()
    except Exception:
        pass
    try:
        proc.wait(timeout=5)
        return
    except Exception:
        pass
    try:
        proc.kill()
    except Exception:
        pass
    try:
        proc.wait(timeout=5)
    except Exception:
        pass


def main():
    node = find_node()
    if not node or not ENTRY.is_file():
        print("环境不具备：找不到 node（WHALE_NODE / PATH）或 whale-memory-serve.mjs。自查未执行。")
        print("  node  ：" + str(node))
        print("  entry ：" + str(ENTRY))
        return 2

    root = Path(tempfile.mkdtemp(prefix="whale-http-smoke-"))
    # 令牌文件必须在数据根之外（服务会拒绝把它放进数据根：备份会把它带走），所以数据根是 root/data
    data_root = root / "data"
    token_file = root / "serve.token"
    print("临时数据根：" + str(data_root))
    proc = None
    reader = None
    try:
        cmd = [
            str(node), str(ENTRY),
            "--data", str(data_root),
            "--token-file", str(token_file),
            "--port", "0",
            "--quiet", "true",
        ]
        proc = subprocess.Popen(
            cmd,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            encoding="utf-8",
            errors="replace",
        )

        first = {}

        def read_first_line():
            try:
                first["line"] = proc.stdout.readline()
            except Exception as exc:  # pragma: no cover
                first["error"] = exc

        reader = threading.Thread(target=read_first_line, daemon=True)
        reader.start()
        reader.join(15)
        if reader.is_alive():
            check("服务在 15 秒内打印启动信息", False, "stdout 第一行还没来")
            return 1
        line = (first.get("line") or "").strip()
        if not line:
            err = ""
            if proc.poll() is not None and proc.stderr is not None:
                try:
                    err = proc.stderr.read() or ""
                except Exception:
                    err = ""
            check("服务打印了启动信息", False, err[:500])
            return 1
        try:
            ready = json.loads(line)
        except ValueError:
            check("启动信息是 JSON", False, line[:300])
            return 1
        url = ready.get("url")
        if not url:
            check("启动信息里有 url", False, line[:300])
            return 1
        check("服务启动并打印 url", True, url)

        deadline = time.time() + 5
        token_text = ""
        while time.time() < deadline:
            if token_file.is_file():
                try:
                    token_text = token_file.read_text(encoding="utf-8").strip()
                except OSError:
                    token_text = ""
                if token_text:
                    break
            time.sleep(0.05)
        if not check("读到令牌文件", bool(token_text), str(token_file)):
            return 1

        client = WhaleMemoryHTTP(url, token_file=str(token_file))

        health = client.health()
        check("health() 返回 ok:true", health.get("ok") is True,
              json.dumps(health, ensure_ascii=False))

        anon = WhaleMemoryHTTP(url, token="")
        try:
            anon.info()
        except WhaleMemoryHTTPError as exc:
            check("不带令牌请求被拒（401）", exc.status == 401,
                  "status=%r code=%r detail=%r" % (exc.status, exc.code, exc.detail))
        else:
            check("不带令牌请求被拒（401）", False, "没有抛错")

        original = "自查：在西湖边坐到天黑"
        made = client.write(original, feeling=["平静"], weight="important") or {}
        check("write 返回 id 与 day",
              bool(made.get("id")) and bool(made.get("day")),
              json.dumps(made, ensure_ascii=False))
        exp_id = made.get("id")
        if not exp_id:
            check("拿到 id 才能继续", False, "write 没有返回 id")
            return 1

        hits = client.recall("西湖", limit=3) or {}
        check("recall 命中刚写的那条",
              any(item.get("id") == exp_id for item in hits.get("items", [])),
              json.dumps(hits, ensure_ascii=False)[:300])

        revised = client.revise(exp_id, "后来想起还是想笑") or {}
        check("revise 返回 ok", revised.get("ok") is True,
              json.dumps(revised, ensure_ascii=False))

        one = client.read(id=exp_id) or {}
        rows = one.get("items", [])
        row = rows[0] if rows else {}
        check("read(id=...) 原文没变、later 有一条",
              row.get("text") == original and len(row.get("later", [])) == 1,
              json.dumps(row, ensure_ascii=False)[:400])

        try:
            past = client.read(as_of="2000-01-01")
            check("read(as_of=...) 映射成 asOf 且返回空列表",
                  past.get("items") == [] and past.get("asOf") == "2000-01-01",
                  json.dumps(past, ensure_ascii=False)[:300])
        except WhaleMemoryHTTPError as exc:
            check("read(as_of=...) 映射成 asOf 且返回空列表", False,
                  "抛了 WhaleMemoryHTTPError：status=%r code=%r detail=%r"
                  % (exc.status, exc.code, exc.detail))

        key = "smoke-http-idempotency-1"
        before_items = (client.read(limit=50) or {}).get("items", [])
        client.write("自查：幂等写一次", idempotency_key=key)
        client.write("自查：幂等写一次", idempotency_key=key)
        after_items = (client.read(limit=50) or {}).get("items", [])
        check("同一个 idempotency_key 写两次只多一条",
              len(after_items) - len(before_items) == 1,
              "before=%d after=%d" % (len(before_items), len(after_items)))

        sealed = client.seal(exp_id, note="自查用的封存理由") or {}
        check("seal 返回 ok 且不是 noop",
              sealed.get("ok") is True and sealed.get("noop") is False,
              json.dumps(sealed, ensure_ascii=False))

        hits2 = client.recall("西湖", limit=3) or {}
        check("seal 之后 recall 不再出现",
              all(item.get("id") != exp_id for item in hits2.get("items", [])),
              json.dumps(hits2, ensure_ascii=False)[:300])

        try:
            missing = client.seal("exp_根本没有这条", note="x")
        except WhaleMemoryHTTPError as exc:
            check("seal 不存在的 id 返回 ok:false（不抛）", False,
                  "抛了 WhaleMemoryHTTPError：status=%r code=%r detail=%r"
                  % (exc.status, exc.code, exc.detail))
        else:
            check("seal 不存在的 id 返回 ok:false（不抛）",
                  missing.get("ok") is False,
                  json.dumps(missing, ensure_ascii=False)[:300])

        try:
            client.write("   ")
        except WhaleMemoryHTTPError as exc:
            check("空正文 write 抛 WhaleMemoryHTTPError 且 status==400",
                  exc.status == 400,
                  "status=%r code=%r detail=%r" % (exc.status, exc.code, exc.detail))
        else:
            check("空正文 write 抛 WhaleMemoryHTTPError 且 status==400",
                  False, "没有抛错")

        try:
            report = client.doctor()
            check("doctor() 返回里有 report",
                  isinstance(report.get("report"), dict),
                  json.dumps(report, ensure_ascii=False)[:300])
        except WhaleMemoryHTTPError as exc:
            check("doctor() 返回里有 report", False,
                  "抛了 WhaleMemoryHTTPError：status=%r code=%r detail=%r"
                  % (exc.status, exc.code, exc.detail))

        metrics = client.metrics() or {}
        metrics_text = json.dumps(metrics, ensure_ascii=False)
        check("metrics() 里没有正文", original not in metrics_text, metrics_text[:300])
    finally:
        stop_process(proc)
        if reader is not None and reader.is_alive():
            reader.join(1)
        if str(root).startswith(tempfile.gettempdir()):
            shutil.rmtree(root, ignore_errors=True)

    if FAILED:
        print("\n自查失败 %d 项：" % len(FAILED))
        for item in FAILED:
            print("  - " + item)
        return 1
    print("\n自查通过：HTTP 客户端的 %d 项检查全部成立。" % len(CHECKS))
    return 0


if __name__ == "__main__":
    sys.exit(main())
