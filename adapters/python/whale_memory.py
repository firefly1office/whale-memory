"""以前的文件名，留着给已经在用的程序。现在叫 ``then_later.py``，旧类名就是新类。

拷到别处用的话，把旁边的 ``then_later.py`` 一起拷走。
"""

try:
    from .then_later import ThenLater as WhaleMemory, ThenLaterError as WhaleMemoryError, available, default_cli_path
except ImportError:  # 直接放在搜索路径上用，不在包里
    from then_later import ThenLater as WhaleMemory, ThenLaterError as WhaleMemoryError, available, default_cli_path

__all__ = ["WhaleMemory", "WhaleMemoryError", "available", "default_cli_path"]
