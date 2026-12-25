"""验证发布版路径重映射和签名、重新打包时的拦截。"""
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import build_paths
import package_macos


class BuildPathsTests(unittest.TestCase):
    def test_preserves_encoded_flags_and_paths_with_spaces(self):
        root = Path("/Volumes/Build Area/CorgiBox")
        original = "--cfg\x1fcustom_flag"
        with patch.dict(os.environ, {"CARGO_ENCODED_RUSTFLAGS": original,
                                     "RUSTFLAGS": "--ignored", "CARGO_HOME": str(root / "cargo")}):
            with patch.object(build_paths, "ROOT", root):
                flags = build_paths.rustflags().split("\x1f")
        self.assertEqual(flags[:2], ["--cfg", "custom_flag"])
        self.assertNotIn("--ignored", flags)
        self.assertLess(flags.index(f"--remap-path-prefix={root}=/build/corgibox"),
                        flags.index(f"--remap-path-prefix={root}/cargo=/build/cargo"))

    def test_plain_flags_and_custom_rustup(self):
        with patch.dict(os.environ, {"RUSTFLAGS": "-C opt-level=s",
                                     "RUSTUP_HOME": "/Volumes/Toolchain"}, clear=True):
            args = build_paths.rustflags().split("\x1f")
        self.assertEqual(args[:2], ["-C", "opt-level=s"])
        self.assertIn("--remap-path-prefix=/Volumes/Toolchain=/build/rustup", args)

    def test_detects_private_paths_without_logging_them(self):
        with tempfile.TemporaryDirectory() as tmp:
            file = Path(tmp) / "fixture"
            for root in [Path("/Users/test-account"), Path("/home/test-user"),
                         Path("/private/var/folders/mock"), build_paths.ROOT]:
                file.write_bytes(b"\x00" + os.fsencode(root / "src/lib.rs") + b"\x00")
                with self.assertRaisesRegex(ValueError, "未脱敏") as exc:
                    build_paths.check_binary(file)
                self.assertNotIn(str(root), str(exc.exception))
            file.write_bytes(b"/build/cargo/registry/src/index/lib.rs\x00/build/corgibox/src")
            build_paths.check_binary(file)

    def test_verifies_all_bundled_executables(self):
        with tempfile.TemporaryDirectory() as tmp:
            app = Path(tmp) / "CorgiBox.app"
            parent = app / "Contents/MacOS"
            parent.mkdir(parents=True)
            notices = parent.parent / "Resources/THIRD_PARTY_NOTICES.txt"
            notices.parent.mkdir()
            notices.write_bytes((package_macos.ROOT / "src-tauri" / notices.name).read_bytes())
            info = {"CFBundleIdentifier": package_macos.IDENTIFIER,
                    "CFBundleShortVersionString": package_macos.VERSION,
                    "LSMinimumSystemVersion": package_macos.MINIMUM}
            (parent.parent / "Info.plist").write_bytes(package_macos.plistlib.dumps(info))
            files = [parent / n for n in ("corgibox", "vision-ocr", "screen-capture-selection")]
            for f in files:
                f.write_bytes(b"clean")
            with patch.object(package_macos, "read", side_effect=lambda cmd, *_:
                              "arm64" if cmd == "lipo" else "minos " + package_macos.MINIMUM):
                for f in files:
                    f.write_bytes(b"/Users/test-account/source.rs")
                    with self.assertRaisesRegex(ValueError, f.name):
                        package_macos.verify_app(app, "arm64")
                    f.write_bytes(b"clean")
