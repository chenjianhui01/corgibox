#!/usr/bin/env python3
"""执行正式发布命令，确认公开产物可用后才回收本地构建缓存。"""
import argparse
import hashlib
import json
import os
import re
import subprocess
import sys

from build_cache import ROOT, clean

API = "https://api.github.com/repos/chenjianhui01/corgibox"
SITE = "https://www.corgi2hub.cn/corgibox"


def get(url):
    # 不把凭据放入命令行，也不向官网或重定向地址发送 GitHub 凭据。
    args = ["curl", "-q", "-fsS", "--http1.1", "--connect-timeout", "8",
            "--max-time", "30", "--retry", "2"]
    headers = b""
    if url.startswith(API + "/"):
        token = os.getenv("GITHUB_TOKEN") or (ROOT / "github-token.txt").read_text().strip()
        if not token or "\n" in token or "\r" in token:
            raise ValueError("GitHub 凭据不可用")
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


def verify(version, commit, with_site):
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
    if with_site:
        if json.loads(get(f"{SITE}/latest.json"))["version"] != version:
            raise ValueError("官网版本尚未同步")
        for checksum, _ in files[1::2]:
            if get(f"{SITE}/downloads/{checksum.name}") != checksum.read_bytes():
                raise ValueError("官网校验文件不匹配")


def finish(with_site, command):
    version, commit = release_context()
    if command:
        subprocess.run(command, cwd=ROOT, check=True)
    verify(version, commit, with_site)
    if (version, commit) != release_context():
        raise ValueError("校验期间版本或提交发生变化")
    print(f"v{version} 正式发布校验通过，开始清理构建缓存。", flush=True)
    clean("clean")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("mode", choices=("publish", "verify"))
    parser.add_argument("--with-site", action="store_true", help="同时核对官网版本和校验文件")
    argv = sys.argv[1:]
    split = argv.index("--") if "--" in argv else len(argv)
    args = parser.parse_args(argv[:split])
    command = argv[split + 1:]
    if (args.mode == "publish") != bool(command):
        parser.error("publish 需要在 -- 后指定发布命令，verify 仅校验已发布版本")
    try:
        finish(args.with_site, command)
    except subprocess.CalledProcessError as error:
        sys.exit(f"外部命令执行失败，退出码 {error.returncode}。请检查发布和清理状态。")
    except (OSError, ValueError, KeyError, TypeError) as error:
        sys.exit(f"发布校验或缓存清理未完成，{error}")
