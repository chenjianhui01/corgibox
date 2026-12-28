"""从锁定的双架构 Cargo 依赖和 pnpm 生产依赖生成离线声明。"""
import argparse
import hashlib
import json
import re
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
OUTPUT = ROOT / "src-tauri/THIRD_PARTY_NOTICES.txt"
INVENTORY = ROOT / "docs/third-party.md"
NOTICE = re.compile(r"(?:licen[sc]es?|copying|copyright|notices?|unlicense|patents|third[_-]party)(?:$|[-_.])", re.I)


def read_json(*args):
    return json.loads(subprocess.check_output(args, cwd=ROOT))


def validate_assets(root=ROOT):
    reviewed = (root / "docs/licenses/assets.sha256").read_text().splitlines()
    folders = ("assets/references/corgi", "src-tauri/icons", "src/assets")
    extensions = {".png", ".jpg", ".jpeg", ".icns", ".ico", ".svg", ".webp", ".gif", ".avif"}
    files = sorted((p for folder in folders for p in (root / folder).rglob("*")
                   if p.is_file() and p.suffix.lower() in extensions), key=str)
    actual = [f"{hashlib.sha256(p.read_bytes()).hexdigest()}  {p.relative_to(root)}" for p in files]
    if not actual or actual != reviewed:
        raise ValueError("图像清单变更，请按 docs/assets.md 核对授权和摘要")


def dependencies():
    installed = ROOT / "node_modules/.pnpm/lock.yaml"
    if not installed.is_file() or installed.read_bytes() != (ROOT / "pnpm-lock.yaml").read_bytes():
        raise ValueError("请使用 pnpm install --frozen-lockfile 同步依赖")
    project_license = json.loads((ROOT / "package.json").read_text()).get("license")
    packages = {}
    for target in ("aarch64", "x86_64"):
        data = read_json("cargo", "metadata", "--locked", "--format-version", "1",
                         "--manifest-path", "src-tauri/Cargo.toml",
                         "--filter-platform", target + "-apple-darwin")
        for p in data["packages"]:
            if p["id"] == data["resolve"]["root"] or Path(p["manifest_path"]) == ROOT / "src-tauri/gif-encoder/Cargo.toml":
                if project_license != "Apache-2.0" or p["license"] != project_license:
                    raise ValueError("请核对 package.json 与 src-tauri/Cargo.toml 的项目许可")
                continue
            if not p["license"] or not (p["source"] or "").startswith("registry+"):
                raise ValueError(f"需人工核对依赖来源与许可 {p['name']}")
            key = ("Rust", p["name"], p["version"], p["license"])
            packages[key] = Path(p["manifest_path"]).parent
    for group in read_json("pnpm", "licenses", "list", "--prod", "--json").values():
        for p in group:
            for path in p["paths"]:
                pkg = json.loads((Path(path) / "package.json").read_text())
                if pkg["name"] != p["name"] or pkg["version"] not in p["versions"]:
                    raise ValueError("请使用 pnpm install --frozen-lockfile 同步依赖")
                packages["npm", p["name"], pkg["version"], p["license"]] = Path(path)
    return packages


def normalize(text):
    return "\n".join(line.rstrip() for line in text.splitlines()).strip()


def license_files(directory):
    return [p for p in sorted(directory.rglob("*")) if NOTICE.match(p.name)
            and p.suffix.lower() not in (".rs", ".js", ".map", ".ts")
            and p.is_file() and not p.is_symlink()]


def supplemental(name, version, roots):
    # 下列包仅声明 SPDX，或将许可文件放在同一上游工作区的根目录。
    if name in {"objc2", "block2", "dispatch2"} or name.startswith("objc2-"):
        return [ROOT / "docs/licenses/objc2.md", ROOT / "docs/licenses/objc2-MIT.txt"]
    if (name, version) == ("alloc-stdlib", "0.3.0"):
        return [roots["alloc-no-stdlib"] / "LICENSE"]
    if (name, version) == ("selectors", "0.38.0"):
        return [roots["cssparser"] / "LICENSE"]
    if (name, version) == ("tauri-plugin", "2.7.2"):
        return [roots["tauri"] / f for f in ("LICENSE-MIT", "LICENSE-APACHE-2.0")]
    if (name, version) == ("@tauri-apps/plugin-dialog", "2.8.4"):
        return [roots["tauri-plugin-dialog"] / f for f in ("LICENSE_MIT", "LICENSE_APACHE-2.0")]
    if (name, version) == ("static_vcruntime", "3.0.0"):
        return [roots["tauri"] / "LICENSE-APACHE-2.0"]
    return []


def render(packages):
    roots = {k[1]: d for k, d in packages.items()}
    sections = {}
    lines = ["柯基盒 CorgiBox · 第三方开源许可 / Third-party notices",
             "列出前端生产依赖及 macOS 双架构 Rust 依赖，含部分仅用于构建和测试的组件。",
             "各项编号对应后文去重后的许可与声明。可按组件名或编号搜索。",
             "MPL-2.0 组件的未修改源码可通过对应的版本链接获取，适用 Mozilla Public License 2.0。",
             "Unmodified MPL-2.0 sources are available under MPL 2.0 at the URLs listed below.",
             "", (ROOT / "NOTICE").read_text().rstrip(), "",
             (ROOT / "LICENSE").read_text().rstrip(), "", "组件索引 / Components", ""]
    for (kind, name, version, license_id), directory in sorted(packages.items()):
        files = license_files(directory) + supplemental(name, version, roots)
        texts = [normalize(f.read_text(encoding="utf-8-sig")) for f in files]
        if not any(len(t) > 450 for t in texts):
            raise ValueError(f"{name} {version} 缺少许可全文，请核对上游")
        ids = [sections.setdefault(t, f"[L{len(sections)+1:03}]") for t in texts if t]
        url = (f"https://crates.io/api/v1/crates/{name}/{version}/download" if kind == "Rust"
               else f"https://www.npmjs.com/package/{name}/v/{version}")
        lines.extend([f"{kind}  {name} {version}  ·  {license_id}", "  " + " ".join(dict.fromkeys(ids)),
                      "  " + url, ""])
    for text, code in sections.items():
        lines.extend(["=" * 72, code, "", text, ""])
    return "\n".join(lines)


def validate_inventory(packages):
    actual = {(n, v, lic) for _, n, v, lic in packages}
    table = set(re.findall(r"^\| \[([^\]]+)\]\([^)]+\) \| ([^|]+?) \| ([^|]+?) \|",
                           INVENTORY.read_text(), re.M))
    if not actual or actual != table:
        raise ValueError(f"请同步 docs/third-party.md 的变更项 {sorted(actual ^ table)[:6]}")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--write", action="store_true")
    args = parser.parse_args()
    validate_assets()
    packages = dependencies()
    validate_inventory(packages)
    data = render(packages).encode()
    if args.write:
        OUTPUT.write_bytes(data)
    elif not OUTPUT.is_file() or OUTPUT.read_bytes() != data:
        raise SystemExit("第三方许可缺失或已过期，请运行 pnpm notices:generate 并复核差异")
    print(f"第三方许可核对完成，共 {len(packages)} 项，{len(data)} 字节")


if __name__ == "__main__":
    main()
