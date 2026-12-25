#!/usr/bin/env python3
"""只管理当前项目生成的文件。不会调用全局清理或跟随外部 target 路径。"""
import argparse
import fcntl
import shutil
import subprocess
import sys
from contextlib import ExitStack
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
TARGET = Path("src-tauri/target")
PROFILES = tuple(base / profile
                 for base in (TARGET, TARGET / "aarch64-apple-darwin", TARGET / "x86_64-apple-darwin")
                 for profile in ("debug", "release"))
LIMIT_KIB = 8 * 1024 * 1024
INTERMEDIATES = ("incremental", "deps", "build", ".fingerprint", "examples")
GENERATED = ("dist", "src-tauri/gen/schemas", "node_modules/.vite",
             "node_modules/.vite-temp", "node_modules/.cache/prettier")


def checked(root, relative):
    path = root / relative
    if path.resolve() != path or root not in path.parents or path.is_mount():
        raise ValueError(f"拒绝清理链接或项目外路径 {path}")
    return path


def size(path):
    if not path.exists():
        return 0
    return int(subprocess.check_output(["du", "-sk", str(path)]).split()[0])


def clean(mode, root=ROOT, limit=LIMIT_KIB):
    profiles = [checked(root, path) for path in PROFILES]
    sizes = [size(path) for path in profiles]
    if mode == "status":
        for path, kib in zip(profiles, sizes):
            print(f"{path.relative_to(root)}  {kib / 1024:.1f} MiB")
        print(f"日常清理阈值  {limit / 1024:.0f} MiB")
        for name in GENERATED:
            print(f"{name}  {size(checked(root, name)) / 1024:.1f} MiB")
        return
    if mode == "prune" and sum(sizes) < limit:
        return

    # 超限时从最大的编译目录开始回收，保留应用包和其他目标的热缓存。
    selected = profiles
    if mode == "prune":
        selected = []
        remaining = sum(sizes)
        for path, kib in sorted(zip(profiles, sizes), key=lambda pair: -pair[1]):
            if remaining < limit:
                break
            selected.append(path)
            remaining -= kib

    paths = [p / name for p in selected for name in INTERMEDIATES]
    if mode == "clean":
        paths.extend(root / name for name in GENERATED)
        for profile in profiles:
            paths.extend(profile / name for name in (
                "corgibox", "corgibox.d", "libcorgibox_lib.a", "libcorgibox_lib.d",
                "libcorgibox_lib.dylib", "libcorgibox_lib.rlib",
                "screen-capture-selection", "vision-ocr",
            ))
    paths = [checked(root, p.relative_to(root)) for p in paths if p.exists() or p.is_symlink()]
    if not paths:
        print("没有需要清理的缓存。")
        return
    if subprocess.check_output(["git", "ls-files", "--", *[p.relative_to(root) for p in paths]], cwd=root):
        raise ValueError("清理范围内有 Git 跟踪的文件，已停止。")
    # 与 Cargo 复用同一把锁。保留锁文件本身，防止另一个进程绕开旧锁。
    with ExitStack() as stack:
        for profile in profiles:
            if profile.is_dir():
                lock = checked(root, profile.relative_to(root) / ".cargo-lock")
                handle = stack.enter_context(lock.open("a+b"))
                fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
        before = sum(size(p) for p in paths)
        for path in paths:
            if path.is_dir():
                shutil.rmtree(path)
            else:
                path.unlink()
        print(f"已清理 {before / 1024:.1f} MiB 构建文件，保留依赖、应用包和安装包。")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("mode", choices=("status", "prune", "clean"))
    mode = parser.parse_args().mode
    try:
        clean(mode)
    except BlockingIOError:
        print("Cargo 正在编译，已跳过清理。", file=sys.stderr)
        sys.exit(0 if mode == "prune" else 1)
    except (OSError, ValueError, subprocess.CalledProcessError) as error:
        sys.exit(f"构建缓存检查失败，{error}")
