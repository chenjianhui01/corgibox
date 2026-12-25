"""在签名构建中隐藏本机目录，并拒绝含开发机路径的可执行文件。"""
import os
import re
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SEPARATOR = "\x1f"


def build_roots():
    home = Path.home()
    roots = [
        (home, "/build/user"),
        (Path(os.environ.get("CARGO_HOME") or home / ".cargo"), "/build/cargo"),
        (Path(os.environ.get("RUSTUP_HOME") or home / ".rustup"), "/build/rustup"),
        (Path(tempfile.gettempdir()), "/build/tmp"),
        (ROOT, "/build/corgibox"),
    ]
    # rustc 优先采用最后一个匹配项，更具体的路径放后面。
    mapping = {}
    for path, replacement in roots:
        for candidate in (path.absolute(), path.resolve()):
            if candidate != Path("/"):
                mapping[str(candidate)] = replacement
    return sorted(mapping.items(), key=lambda pair: len(pair[0]))


def rustflags():
    previous = os.environ.get("CARGO_ENCODED_RUSTFLAGS")
    if previous is None:
        previous = SEPARATOR.join(os.environ.get("RUSTFLAGS", "").split())
    flags = [previous] if previous else []
    for path, replacement in build_roots():
        if SEPARATOR in path:
            raise ValueError("构建目录含 Cargo 保留分隔符")
        flags.append(f"--remap-path-prefix={path}={replacement}")
    return SEPARATOR.join(flags)


def check_binary(binary):
    data = binary.read_bytes()
    if any(os.fsencode(path + "/") in data for path, _ in build_roots()) or re.search(
        rb"/(?:Users|home)/[^/\x00-\x1f]{1,255}/|/var/folders/", data
    ):
        raise ValueError(f"{binary.name} 含未脱敏的构建路径，请重新构建")


if __name__ == "__main__":
    sys.stdout.write(rustflags())
