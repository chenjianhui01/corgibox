#!/usr/bin/env python3
"""验证正式发布，发布成功后快进 main 并回收构建缓存。"""
import argparse
import hashlib
import json
import os
import re
import stat
import subprocess
import sys
from pathlib import Path

from build_cache import ROOT, clean

API = "https://api.github.com/repos/chenjianhui01/corgibox"
ORIGINS = {
    f"{prefix}chenjianhui01/corgibox{suffix}"
    for prefix in ("https://github.com/", "git@github.com:", "ssh://git@github.com/")
    for suffix in ("", ".git")
}
TOKEN_FILE = Path.home() / ".config" / "corgibox-release" / "github-token"


def github_token():
    token = os.getenv("GITHUB_TOKEN")
    if not token:
        try:
            # 不从工作区读取凭据，不跟随令牌文件的符号链接。
            folder = TOKEN_FILE.parent.lstat()
            if (not stat.S_ISDIR(folder.st_mode) or folder.st_uid != os.getuid()
                    or folder.st_mode & 0o077):
                raise ValueError("发布凭据目录须由当前用户独占，请检查权限 0700")
            fd = os.open(TOKEN_FILE, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
            with os.fdopen(fd, "rb") as stream:
                info = os.fstat(stream.fileno())
                if (not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid()
                        or info.st_mode & 0o077 or info.st_nlink != 1):
                    raise ValueError("GitHub 凭据须为当前用户独占的普通文件，请检查权限 0600")
                token = stream.read().decode("ascii").rstrip("\r\n")
        except FileNotFoundError:
            raise ValueError("请设置 GITHUB_TOKEN 或配置 ~/.config/corgibox-release/github-token") from None
        except (OSError, UnicodeDecodeError):
            raise ValueError("无法读取 GitHub 发布凭据，请检查文件类型、权限和编码") from None
    if not token or not token.isascii() or not token.isprintable() or " " in token:
        raise ValueError("GitHub 凭据不可用")
    return token


def get(url):
    # 凭据仅通过标准输入传给固定仓库的 GitHub API，禁止重定向。
    args = ["curl", "-q", "-fsS", "--http1.1", "--connect-timeout", "8",
            "--max-time", "30", "--retry", "2"]
    if not url.startswith(API + "/"):
        raise ValueError("只允许访问当前仓库的 GitHub API")
    token = github_token()
    args.extend(["-H", "@-"])
    headers = f"Authorization: Bearer {token}\n".encode()
    return subprocess.check_output([*args, url], input=headers)


def git(*args):
    return subprocess.check_output(["git", *args], cwd=ROOT, text=True).strip()


def release_context():
    version = json.loads((ROOT / "package.json").read_text())["version"]
    if not re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+", version):
        raise ValueError("仅支持正式版本号")
    tag = "v" + version
    commit = git("rev-parse", "HEAD")
    if git("branch", "--show-current") != "release/" + tag or git("rev-parse", tag + "^{commit}") != commit:
        raise ValueError("当前分支、标签和项目版本不匹配")
    return version, commit


def verify(version, commit):
    tag = "v" + version
    # 已发布至 v0.2.18 的版本只有 arm64，继续按原归档验证。
    legacy = tuple(map(int, version.split("."))) <= (0, 2, 18)
    directory = ROOT.parent / "corgibox-release"
    built = ROOT / "src-tauri/target/installers"
    if not legacy and (built / f"CorgiBox-{tag}-macos-arm64.dmg").exists():
        directory = built
    files = []
    for arch in (("arm64",) if legacy else ("arm64", "x86_64")):
        name = f"CorgiBox-{tag}-macos-{arch}.dmg"
        dmg = directory / name
        checksum = directory / (name + ".sha256")
        if not dmg.stat().st_size:
            raise ValueError(f"本地安装包为空，{name}")
        digest = hashlib.sha256(dmg.read_bytes()).hexdigest()
        if checksum.read_text().split() != [digest, name]:
            raise ValueError(f"本地安装包与校验文件不匹配，{name}")
        files.extend([(dmg, digest), (checksum, hashlib.sha256(checksum.read_bytes()).hexdigest())])

    release = json.loads(get(f"{API}/releases/tags/{tag}"))
    if (release["tag_name"] != tag or release["draft"] or release["prerelease"]
            or not release["published_at"]):
        raise ValueError("GitHub 正式版尚未发布")
    for ref in (tag, "release/" + tag):
        if json.loads(get(f"{API}/commits/{ref}"))["sha"] != commit:
            raise ValueError(f"远端 {ref} 与本地提交不一致")
    assets = {a["name"]: a for a in release["assets"]}
    for file, sha in files:
        asset = assets.get(file.name)
        if (not asset or asset["state"] != "uploaded" or asset["size"] != file.stat().st_size
                or asset["digest"] != "sha256:" + sha):
            raise ValueError(f"GitHub 发布文件缺失或校验失败，{file.name}")


def sync_main(version, commit):
    """只推送已验证的正式版提交。失败可在发布分支重新校验并继续。"""
    if git("status", "--porcelain", "--untracked-files=all"):
        raise ValueError("工作区有未提交的变更，已停止同步 main")
    if "branch refs/heads/main" in git("worktree", "list", "--porcelain").splitlines():
        raise ValueError("main 正在其他工作区使用，已停止同步")
    for flags in ((), ("--push",)):
        if git("remote", "get-url", "--all", *flags, "origin") not in ORIGINS:
            raise ValueError("origin 必须仅指向 CorgiBox 主仓库")
    if json.loads(get(f"{API}/releases/latest"))["tag_name"] != "v" + version:
        raise ValueError("此版本不是 GitHub 最新正式版，已停止同步 main")

    def remote_main():
        git("fetch", "--no-tags", "origin", "refs/heads/main:refs/remotes/origin/main")
        return git("rev-parse", "refs/remotes/origin/main")

    remote = remote_main()
    for label, tip in (("本地", git("rev-parse", "refs/heads/main")), ("远端", remote)):
        if git("merge-base", tip, commit) != tip:
            raise ValueError(f"{label} main 有发布版本未包含的提交，请先检查分支差异")

    if remote != commit:
        # 普通推送会拒绝并发产生的非快进更新。禁用隐式跟随标签和镜像推送。
        git("-c", "push.followTags=false", "-c", "remote.origin.mirror=false",
            "push", "origin", f"{commit}:refs/heads/main")
        if remote_main() != commit:
            raise ValueError("同步期间远端 main 已变化，请检查远端提交")
    git("switch", "--no-overwrite-ignore", "main")
    git("merge", "--ff-only", "--no-overwrite-ignore", commit)
    if git("rev-parse", "HEAD") != commit:
        raise ValueError("本地 main 与发布提交不一致，请检查本地提交")
    print(f"已切回 main，本地与远端均为 {commit[:12]}。", flush=True)


def finish(command, *, sync=False):
    version, commit = release_context()
    if command:
        subprocess.run(command, cwd=ROOT, check=True)
    verify(version, commit)
    if (version, commit) != release_context():
        raise ValueError("校验期间版本或提交发生变化")
    if command or sync:
        try:
            sync_main(version, commit)
        except (OSError, ValueError, KeyError, subprocess.CalledProcessError) as error:
            raise ValueError(
                f"v{version} 已发布并校验通过，但 main 同步未完成。"
                f"排查后在 release/v{version} 执行 pnpm release:verify --sync-main。{error}"
            ) from error
    print(f"v{version} 正式发布校验通过，开始清理构建缓存。", flush=True)
    clean("clean")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("mode", choices=("publish", "verify"))
    parser.add_argument("--sync-main", action="store_true",
                        help="分步发布或重试时，校验成功后快进并切回 main。publish 默认执行")
    argv = sys.argv[1:]
    split = argv.index("--") if "--" in argv else len(argv)
    args = parser.parse_args(argv[:split])
    command = argv[split + 1:]
    if (args.mode == "publish") != bool(command):
        parser.error("publish 需要在 -- 后指定发布命令，verify 仅校验已发布版本")
    try:
        finish(command, sync=args.sync_main)
    except subprocess.CalledProcessError as error:
        sys.exit(f"外部命令执行失败，退出码 {error.returncode}。请检查发布和清理状态。")
    except (OSError, ValueError, KeyError, TypeError) as error:
        sys.exit(f"发布校验或缓存清理未完成，{error}")
