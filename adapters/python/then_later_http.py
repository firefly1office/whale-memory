"""then-later 的 HTTP 客户端（单文件、零第三方依赖）。

它**不重写库**：每个动作都变成一次
`POST http://127.0.0.1:7411/v1/tools/<工具名>`，请求体是参数的 JSON；服务把结果包成
信封 ``{"ok": bool, "result": {...}}``。

契约以 ``docs/contract-v1-zh.md``（1.0）为准。这个客户端只做"传话"，不自己发明语义：

* 传输层失败（连不上、超时、响应不是 JSON），或服务端拒绝（非 2xx，比如 400 / 401 / 503）
  -> 抛 :class:`ThenLaterHTTPError`，带 ``status`` / ``code`` / ``detail`` / ``retry_after``；
* 跑了、但库说不行（目标不存在等）是 **200 + ok:false** -> :meth:`call` 原样返回信封，
  便捷方法原样返回信封里的 ``result``，**不抛**——与已有 CLI 封装"调用方一律先看 ok"的口径一致；
* 参数名与服务一致；Python 关键字参数用下划线，只有 ``as_of=`` 会转成服务里的 ``asOf``。
  **只做这一个映射**：服务对不认识的字段直接 400，拼错不会被悄悄当成默认值。

令牌来源：``token`` 参数 > ``token_file`` > 环境变量 ``THEN_LATER_SERVE_TOKEN``。
``token`` 与 ``token_file`` 二选一（同时给会抛错）；两者都没有时读环境变量，
环境变量也没有就抛。``token_file`` 读出来去掉首尾空白。

服务只接受回环地址，带 ``Origin`` 的请求一律拒绝；这里也**不设置 Origin 头**。
请求总是直接连 ``base_url``：不走系统或环境变量里的代理，也不跟重定向（收到 3xx 就抛错）。

用法::

    from then_later_http import ThenLaterHTTP

    mem = ThenLaterHTTP("http://127.0.0.1:7411", token_file="serve.token")
    if not mem.health().get("ok"):
        raise SystemExit("服务没起来")
    made = mem.write("今天把柜子修好了", weight="important")
    hits = mem.recall("柜子", limit=3)
    mem.revise(made["id"], "后来把手也装上了")
    mem.seal(made["id"], note="先不提这件事")

只依赖 CPython 3.8+ 标准库（urllib.request / urllib.error / http.client / json / os / uuid / typing）。
"""

import http.client
import json
import os
import urllib.error
import urllib.request
import uuid
from typing import Any, Dict, Optional

__all__ = ["ThenLaterHTTP", "ThenLaterHTTPError"]


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    """服务从不重定向，所以一律不跟：urllib 会把 Authorization 头原样带给下一个地址，还会把 POST 改成没有正文的 GET。"""

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


#: urlopen 默认照 http_proxy 等环境变量和系统设置走代理，对 127.0.0.1 也一样：令牌和记忆正文会先交给代理。
#: 空的 ProxyHandler 就是不用任何代理。
_OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}), _NoRedirect)


def _parse_retry_after(value: Any) -> Optional[int]:
    if value is None:
        return None
    try:
        return int(float(str(value).strip()))
    except (TypeError, ValueError):
        return None


class ThenLaterHTTPError(RuntimeError):
    """传输层失败，或服务端拒绝（非 2xx）。

    ``status``：HTTP 状态码；连不上 / 超时时为 ``None``。
    ``code``：服务返回的 ``error.code``；没有就是空串。
    ``detail``：服务返回的 ``error.detail``；没有就是空串。
    ``retry_after``：503 时解析 ``Retry-After`` 头（秒）；其它情况为 ``None``。
    """

    def __init__(self, message: str, *, status: Optional[int] = None, code: str = "",
                 detail: str = "", retry_after: Optional[int] = None) -> None:
        super().__init__(message)
        self.status = status
        self.code = code
        self.detail = detail
        self.retry_after = retry_after


def _read_env(name: str, env: Optional[Dict[str, str]] = None) -> Optional[str]:
    """读环境变量：先看 ``THEN_LATER_*``，没设或是空的再看以前的 ``WHALE_*``。旧名字一直认。"""
    source = os.environ if env is None else env
    value = source.get("THEN_LATER_" + name)
    return value if value and value.strip() else source.get("WHALE_" + name)


class ThenLaterHTTP:
    """一个本机服务地址上的记忆库。只搬数据，不做缓存——每次调用都问一次服务。"""

    def __init__(self, base_url: str = "http://127.0.0.1:7411", token: Optional[str] = None,
                 *, token_file: Optional[str] = None, timeout: Optional[float] = 30.0) -> None:
        self.base_url = str(base_url).rstrip("/")
        self.timeout = None if timeout is None else float(timeout)

        if token is not None and token_file is not None:
            raise ThenLaterHTTPError("token 与 token_file 只能给一个（二选一）")
        if token is not None:
            self.token = str(token)
        elif token_file is not None:
            try:
                with open(str(token_file), "r", encoding="utf-8-sig") as fh:
                    self.token = fh.read().strip()
            except (OSError, UnicodeError):
                raise ThenLaterHTTPError(
                    "Cannot read the UTF-8 token file.（无法读取 UTF-8 令牌文件。）"
                ) from None
        else:
            env_token = _read_env("SERVE_TOKEN")
            if env_token is None:
                raise ThenLaterHTTPError(
                    "必须提供令牌：token 参数、token_file 参数或环境变量 THEN_LATER_SERVE_TOKEN"
                )
            self.token = env_token.strip()

    # ---------------------------------------------------------------- 底层

    def _request(self, method: str, path: str, body: Any = None,
                 headers: Optional[Dict[str, str]] = None) -> Dict[str, Any]:
        """发一次请求，把 2xx 的 JSON 解析成 dict；其余情况抛 ThenLaterHTTPError。"""
        url = self.base_url + path
        req_headers = {
            "Authorization": "Bearer " + self.token,
            "Accept": "application/json",
        }
        if headers:
            for key, value in headers.items():
                if value is not None:
                    req_headers[str(key)] = str(value)

        data = None
        if body is not None:
            data = json.dumps(body, ensure_ascii=False).encode("utf-8")
            req_headers["Content-Type"] = "application/json"

        req = urllib.request.Request(url, data=data, headers=req_headers, method=method)
        try:
            with _OPENER.open(req, timeout=self.timeout) as resp:
                raw = resp.read()
                status = getattr(resp, "status", None)
        except urllib.error.HTTPError as exc:
            raw = b""
            try:
                raw = exc.read()
            except Exception:
                raw = b""
            payload = None
            try:
                payload = json.loads(raw.decode("utf-8"))
            except (UnicodeDecodeError, ValueError):
                payload = None
            err = payload.get("error") if isinstance(payload, dict) else None
            code = ""
            detail = ""
            message = ""
            if isinstance(err, dict):
                code = str(err.get("code") or "")
                message = str(err.get("message") or "")
                detail = str(err.get("detail") or "")
            if not message:
                message = "HTTP %s %s" % (exc.code, getattr(exc, "reason", "") or "")
            retry_after = None
            if exc.code == 503:
                retry_after = _parse_retry_after(
                    exc.headers.get("Retry-After") if exc.headers is not None else None
                )
            raise ThenLaterHTTPError(
                message,
                status=exc.code,
                code=code,
                detail=detail,
                retry_after=retry_after,
            ) from None
        except (urllib.error.URLError, OSError, http.client.HTTPException) as exc:
            reason = getattr(exc, "reason", exc)
            raise ThenLaterHTTPError(
                "请求失败（%s %s）：%s" % (method, url, reason),
                status=None,
                detail=str(reason),
            ) from None

        try:
            text = raw.decode("utf-8")
            parsed = json.loads(text)
        except (UnicodeDecodeError, ValueError) as exc:
            raise ThenLaterHTTPError(
                "响应不是 UTF-8 JSON（%s %s）" % (method, url),
                status=status,
                detail=str(exc),
            ) from None
        if not isinstance(parsed, dict):
            raise ThenLaterHTTPError(
                "响应 JSON 不是对象（%s %s）" % (method, url),
                status=status,
                detail=type(parsed).__name__,
            )
        return parsed

    # ---------------------------------------------------------------- 探活与信息

    def health(self) -> Dict[str, Any]:
        """GET /healthz。不需要令牌，但带着也无妨。"""
        return self._request("GET", "/healthz")

    def info(self) -> Dict[str, Any]:
        """GET /v1/info。版本、契约版本、开着哪些工具。"""
        return self._request("GET", "/v1/info")

    def tools(self) -> Dict[str, Any]:
        """GET /v1/tools。工具表（名字、说明、参数 schema）。"""
        return self._request("GET", "/v1/tools")

    def doctor(self) -> Dict[str, Any]:
        """GET /v1/doctor。对记忆目录做一次体检（只读）。"""
        return self._request("GET", "/v1/doctor")

    def metrics(self) -> Dict[str, Any]:
        """GET /v1/metrics。计数与耗时（不含正文）。"""
        return self._request("GET", "/v1/metrics")

    # ---------------------------------------------------------------- 调工具

    def call(self, tool: str, args: Optional[Dict[str, Any]] = None, *,
             idempotency_key: Any = None) -> Dict[str, Any]:
        """调一个工具，返回服务的信封 ``{"ok": bool, "result": {...}}`` 原样。

        ``idempotency_key=True`` 每次调用都生成新键。超时重试需传相同的字符串键和参数。None 不带。
        「跑了但库说不行」是 200 + ok False，不抛。
        """
        body = dict(args) if args else {}
        headers = {}
        key = idempotency_key
        if key is True:
            key = uuid.uuid4().hex
        if key:
            headers["Idempotency-Key"] = str(key)
        return self._request("POST", "/v1/tools/" + str(tool), body=body, headers=headers)

    # ---------------------------------------------------------------- 便捷方法

    @staticmethod
    def _as_args(opts: Dict[str, Any]) -> Dict[str, Any]:
        # 只做 as_of -> asOf 这一个映射：服务对不认识的字段直接 400，
        # 多转一个字段就等于替调用方猜语义。
        args = {}
        for key, value in opts.items():
            if value is None:
                continue
            if key == "as_of":
                key = "asOf"
            args[key] = value
        return args

    @staticmethod
    def _result(envelope: Dict[str, Any]) -> Dict[str, Any]:
        if isinstance(envelope, dict):
            result = envelope.get("result")
            if isinstance(result, dict):
                return result
        return {}

    def write(self, text: str, *, idempotency_key: Any = None, **fields: Any) -> Dict[str, Any]:
        """写一条经历。返回 result；参数非法（空正文等）由服务返回 400，抛 ThenLaterHTTPError。"""
        args = self._as_args(fields)
        args["text"] = text
        return self._result(self.call("memory_write", args, idempotency_key=idempotency_key))

    def recall(self, query: str = "", *, limit: Any = 3, **opts: Any) -> Dict[str, Any]:
        """召回。空 query = 最近 N 条。limit 必须是数字。"""
        args = self._as_args(opts)
        args["query"] = query
        args["limit"] = limit
        return self._result(self.call("memory_recall", args))

    def read(self, **opts: Any) -> Dict[str, Any]:
        """读列表。``as_of`` 翻回那天；``id`` 只看一条。"""
        return self._result(self.call("memory_read", self._as_args(opts)))

    def detail(self, query: str, **opts: Any) -> Dict[str, Any]:
        args = self._as_args(opts)
        args["query"] = query
        return self._result(self.call("memory_detail", args))

    def revise(self, exp_id: str, thought: str, *, idempotency_key: Any = None,
               **opts: Any) -> Dict[str, Any]:
        """改主意：只追加一条后记，原文不动。找不到目标时 result.ok 为 False。"""
        args = self._as_args(opts)
        args["id"] = exp_id
        args["thought"] = thought
        return self._result(self.call("memory_revise", args, idempotency_key=idempotency_key))

    def seal(self, exp_id: str, *, note: str = "",
             idempotency_key: Any = None) -> Dict[str, Any]:
        """封存。重复封存是 noop。"""
        args = {"id": exp_id, "sealed": True, "note": note}
        return self._result(self.call("memory_seal", args, idempotency_key=idempotency_key))

    def unseal(self, exp_id: str, *, idempotency_key: Any = None) -> Dict[str, Any]:
        """解封。走同一个 memory_seal，只是 sealed=False。"""
        args = {"id": exp_id, "sealed": False}
        return self._result(self.call("memory_seal", args, idempotency_key=idempotency_key))

    def unfinished(self, exp_id: str, state: str, *, note: str = "",
                   idempotency_key: Any = None) -> Dict[str, Any]:
        """没弄完的事：done / shelved / reopen。"""
        args = {"id": exp_id, "state": state, "note": note}
        return self._result(self.call("memory_unfinished", args, idempotency_key=idempotency_key))

    def link(self, from_id: str, to_id: str, reason: str, *,
             idempotency_key: Any = None) -> Dict[str, Any]:
        """把两段经历连起来，必须说为什么。"""
        args = {"from": from_id, "to": to_id, "reason": reason}
        return self._result(self.call("memory_link", args, idempotency_key=idempotency_key))

    def recap(self, days: Any = 7, **opts: Any) -> Dict[str, Any]:
        args = self._as_args(opts)
        args["days"] = days
        return self._result(self.call("memory_recap", args))

    def chapters(self, **opts: Any) -> Dict[str, Any]:
        return self._result(self.call("memory_chapters", self._as_args(opts)))

    def book(self, **opts: Any) -> Dict[str, Any]:
        return self._result(self.call("memory_book", self._as_args(opts)))

    def waking(self, peek: bool = False) -> Dict[str, Any]:
        return self._result(self.call("memory_waking", {"peek": peek}))
