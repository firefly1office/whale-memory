"""以前的文件名，留着给已经在用的程序。现在叫 ``then_later_http.py``，旧类名就是新类。

拷到别处用的话，把旁边的 ``then_later_http.py`` 一起拷走。
"""

try:
    from .then_later_http import ThenLaterHTTP as WhaleMemoryHTTP, ThenLaterHTTPError as WhaleMemoryHTTPError
except ImportError:  # 直接放在搜索路径上用，不在包里
    from then_later_http import ThenLaterHTTP as WhaleMemoryHTTP, ThenLaterHTTPError as WhaleMemoryHTTPError

__all__ = ["WhaleMemoryHTTP", "WhaleMemoryHTTPError"]
