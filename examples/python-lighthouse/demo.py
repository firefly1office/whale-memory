"""Run the fictional lighthouse story using whale-memory's Python CLI adapter."""

import sys
import tempfile
import time
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO_ROOT / "adapters" / "python"))

from whale_memory import WhaleMemory

EXPERIENCE = "我看见灯塔里的灯亮了一整夜。"
FIRST = "我以为守灯人怕黑。"
LATER = "现在觉得，她是在给晚归的船留灯。"


def require_ok(result):
    if result.get("ok") is not True:
        raise RuntimeError(result.get("error", "Memory command failed"))
    return result


def main():
    # Always use a private, disposable store, never an existing memory library.
    with tempfile.TemporaryDirectory(prefix="whale-python-lighthouse-") as data:
        mem = WhaleMemory(data)
        made = require_ok(mem.write(EXPERIENCE, thought=FIRST))
        experience_id, written_at = made["id"], made["at"]

        # The CLI uses the real clock. Make the revision strictly later.
        time.sleep(1.2)
        require_ok(mem.revise(experience_id, LATER))

        current, = require_ok(mem.read(id=experience_id))["items"]
        earlier, = require_ok(mem.read(id=experience_id, as_of=written_at))["items"]
        assert current["text"] == earlier["text"] == EXPERIENCE
        assert current["thought"] == earlier["thought"] == FIRST
        assert current["later"] == [LATER]
        assert earlier["later"] == []

        for label, view in (("Now", current), ("As of the original write", earlier)):
            print(label + ":")
            print("  " + view["text"])
            print("  Then: " + view["thought"])
            for thought in view["later"]:
                print("  Later: " + thought)


if __name__ == "__main__":
    main()
