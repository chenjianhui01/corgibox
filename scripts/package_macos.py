#!/usr/bin/env python3
"""构建带安装前检查的 macOS DMG。默认生成两个架构，产物只写到本项目。"""
import argparse
import hashlib
import json
import plistlib
import re
import subprocess
import tempfile
from pathlib import Path
from xml.etree import ElementTree as ET

from build_paths import check_binary

ROOT = Path(__file__).resolve().parents[1]
TARGET = ROOT / "src-tauri/target"
CONFIG = json.loads((ROOT / "src-tauri/tauri.conf.json").read_text())
MINIMUM = CONFIG["bundle"]["macOS"]["minimumSystemVersion"]
VERSION = CONFIG["version"]
IDENTIFIER = CONFIG["identifier"]
TRIPLES = {"arm64": "aarch64-apple-darwin", "x86_64": "x86_64-apple-darwin"}
CHIPS = {"arm64": "Apple Silicon", "x86_64": "Intel"}


def run(*args):
    subprocess.run(args, check=True, cwd=ROOT)


def read(*args):
    return subprocess.check_output(args, text=True, cwd=ROOT).strip()


def verify_notices(app):
    expected = ROOT / "src-tauri/THIRD_PARTY_NOTICES.txt"
    bundled = app / "Contents/Resources" / expected.name
    if not bundled.is_file() or not expected.stat().st_size or bundled.read_bytes() != expected.read_bytes():
        raise ValueError("应用内第三方许可文件缺失或内容不一致")


def verify_app(app, arch):
    verify_notices(app)
    info = plistlib.loads((app / "Contents/Info.plist").read_bytes())
    for key, expected in (("CFBundleIdentifier", IDENTIFIER), ("CFBundleShortVersionString", VERSION),
                          ("LSMinimumSystemVersion", MINIMUM)):
        if info.get(key) != expected:
            raise ValueError(f"{app} 的 {key} 应为 {expected}，实际为 {info.get(key)}")
    for name in ("corgibox", "vision-ocr", "screen-capture-selection"):
        binary = app / "Contents/MacOS" / name
        check_binary(binary)
        if read("lipo", "-archs", binary) != arch:
            raise ValueError(f"{name} 架构与 {arch} 不匹配")
        metadata = read("xcrun", "vtool", "-show-build", binary)
        versions = re.findall(r"\bminos\s+(\S+)", metadata)
        if versions != [MINIMUM]:
            raise ValueError(f"{name} 最低系统版本应为 {MINIMUM}，实际为 {versions}")
    run("codesign", "--verify", "--deep", "--strict", app)


def distribution(arch):
    # 让安装器在两类 Mac 上原生执行检查，避免打开错误的 Intel 包时要求安装 Rosetta。
    root = ET.Element("installer-gui-script", {"minSpecVersion": "2"})
    ET.SubElement(root, "title").text = f"柯基盒 {VERSION} · {CHIPS[arch]}"
    ET.SubElement(root, "options", {"customize": "never", "hostArchitectures": "arm64,x86_64",
                                    "allow-external-scripts": "false", "require-scripts": "true"})
    ET.SubElement(root, "domains", enable_anywhere="false", enable_currentUserHome="false",
                  enable_localSystem="true")
    ET.SubElement(root, "script").text = (ROOT / "scripts/installer_check.js").read_text()
    check = f"checkCompatibility('{MINIMUM}', '{arch}')"
    ET.SubElement(root, "installation-check", script=check)
    versions = ET.SubElement(ET.SubElement(root, "volume-check"), "allowed-os-versions")
    ET.SubElement(versions, "os-version", min=MINIMUM)
    ET.SubElement(ET.SubElement(root, "choices-outline"), "line", choice="app")
    choice = ET.SubElement(root, "choice", id="app", visible="false", title="CorgiBox")
    ET.SubElement(choice, "pkg-ref", id=IDENTIFIER)
    ET.SubElement(root, "pkg-ref", {"id": IDENTIFIER, "version": VERSION,
                                   "onConclusion": "none"}).text = "CorgiBox.pkg"
    return ET.tostring(root, encoding="utf-8", xml_declaration=True)


def package(app, arch, destination):
    verify_app(app, arch)
    name = f"CorgiBox-v{VERSION}-macos-{arch}"
    destination.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix=arch + "-", dir=destination) as tmp:
        work = Path(tmp)
        payload, image = work / "payload", work / "image"
        payload.mkdir()
        image.mkdir()
        run("ditto", app, payload / "CorgiBox.app")
        manifest = work / "components.plist"
        run("pkgbuild", "--analyze", "--root", payload, manifest)
        components = plistlib.loads(manifest.read_bytes())
        if len(components) != 1 or components[0]["RootRelativeBundlePath"] != "CorgiBox.app":
            raise ValueError("安装包应只包含一个 CorgiBox.app")
        components[0].update(BundleIsRelocatable=False, BundleIsVersionChecked=True,
                             BundleOverwriteAction="upgrade")
        manifest.write_bytes(plistlib.dumps(components))
        run("pkgbuild", "--root", payload, "--install-location", "/Applications",
            "--identifier", IDENTIFIER, "--version", VERSION, "--component-plist", manifest,
            work / "CorgiBox.pkg")
        xml = work / "Distribution"
        xml.write_bytes(distribution(arch))
        pkg = image / (name + ".pkg")
        run("productbuild", "--distribution", xml, "--package-path", work, pkg)
        # 重新解开最终产品，确保安装检查和三个可执行文件均随包分发。
        expanded = work / "expanded"
        run("pkgutil", "--expand-full", pkg, expanded)
        check = ET.parse(expanded / "Distribution").find("installation-check")
        if check is None or check.get("script") != ET.parse(xml).find("installation-check").get("script"):
            raise ValueError("安装器缺少兼容性检查")
        verify_app(expanded / "CorgiBox.pkg/Payload/CorgiBox.app", arch)
        dmg = work / (name + ".dmg")
        run("hdiutil", "create", "-quiet", "-volname", f"CorgiBox {VERSION} {CHIPS[arch]}",
            "-srcfolder", image, "-format", "UDZO", "-imagekey", "zlib-level=9", dmg)
        run("hdiutil", "verify", "-quiet", dmg)
        checksum = work / (dmg.name + ".sha256")
        checksum.write_text(f"{hashlib.sha256(dmg.read_bytes()).hexdigest()}  {dmg.name}\n")
        for item in (dmg, checksum):
            print(item.replace(destination / item.name))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("arch", nargs="?", choices=[*TRIPLES, "all"], default="all")
    parser.add_argument("--built", action="store_true", help="仅打包已构建并签名的应用")
    parser.add_argument("--verify-app", type=Path)
    args = parser.parse_args()
    if args.verify_app:
        if args.arch == "all":
            parser.error("--verify-app 需要指定架构")
        verify_app(args.verify_app.resolve(), args.arch)
        return
    if args.built:
        run("pnpm", "notices:check")
    host = re.search(r"^host: (.+)$", read("rustc", "-vV"), re.M).group(1)
    for arch in (TRIPLES if args.arch == "all" else [args.arch]):
        if not args.built:
            run("./scripts/build_signed_app.sh", arch)
        directory = TARGET if TRIPLES[arch] == host else TARGET / TRIPLES[arch]
        package(directory / "release/bundle/macos/CorgiBox.app", arch, TARGET / "installers")


if __name__ == "__main__":
    main()
