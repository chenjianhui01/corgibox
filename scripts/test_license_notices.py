import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import license_notices as notices
from package_macos import verify_notices


class NoticesTests(unittest.TestCase):
    def test_unreviewed_or_changed_artwork_is_rejected(self):
        with tempfile.TemporaryDirectory() as t:
            root = Path(t)
            directory = root / "src/assets"
            directory.mkdir(parents=True)
            manifest = root / "docs/licenses/assets.sha256"
            manifest.parent.mkdir(parents=True)
            original = directory / "mark.png"
            original.write_bytes(b"brand")
            digest = notices.hashlib.sha256(original.read_bytes()).hexdigest()
            manifest.write_text(f"{digest}  src/assets/mark.png\n")
            notices.validate_assets(root)
            original.write_bytes(b"other")
            with self.assertRaisesRegex(ValueError, "授权"):
                notices.validate_assets(root)
            original.write_bytes(b"brand")
            (directory / "new.svg").write_bytes(b"another")
            with self.assertRaisesRegex(ValueError, "授权"):
                notices.validate_assets(root)

    def test_packaged_notices_must_match(self):
        with tempfile.TemporaryDirectory() as t:
            app = Path(t)
            notice = app / "Contents/Resources" / notices.OUTPUT.name
            notice.parent.mkdir(parents=True)
            with self.assertRaisesRegex(ValueError, "许可"):
                verify_notices(app)
            notice.write_text("truncated")
            with self.assertRaisesRegex(ValueError, "许可"):
                verify_notices(app)
            notice.write_bytes(notices.OUTPUT.read_bytes())
            verify_notices(app)

    def test_missing_text_blocks_generation(self):
        with tempfile.TemporaryDirectory() as t:
            (Path(t) / "LICENSE").write_text("MIT")
            with self.assertRaisesRegex(ValueError, "缺少许可全文"):
                notices.render({("Rust", "sample", "1", "MIT"): Path(t)})

    def test_includes_nested_notices_and_deduplicates(self):
        with tempfile.TemporaryDirectory() as t:
            root = Path(t)
            (root / "LICENSE").write_text("sample terms\n" * 50)
            (root / "vendor").mkdir()
            (root / "vendor/NOTICE").write_text("vendor attribution")
            deps = {("Rust", name, "1", "MIT"): root for name in ("a", "b")}
            result = notices.render(deps)
            self.assertEqual(result.count("sample terms"), 50)
            self.assertEqual(result.count("vendor attribution"), 1)
            self.assertEqual(result.count("[L001] [L002]"), 2)
            self.assertNotIn(t, result)

    def test_version_and_license_changes_are_detected(self):
        with tempfile.TemporaryDirectory() as t:
            path = Path(t) / "list.md"
            path.write_text("| [a](https://example.org) | 1 | MIT | 两者 |\n")
            with patch.object(notices, "INVENTORY", path):
                notices.validate_inventory({("Rust", "a", "1", "MIT"): path})
                for version, license_id in (("2", "MIT"), ("1", "ISC")):
                    with self.assertRaisesRegex(ValueError, "同步"):
                        notices.validate_inventory({("Rust", "a", version, license_id): path})

    def test_project_license_precedes_third_party_components(self):
        header, marker, _ = notices.OUTPUT.read_text().partition("组件索引 / Components")
        self.assertTrue(marker)
        self.assertIn("Version 2.0, January 2004", header)
        self.assertIn("Copyright 2026 chenjianhui01", header)
        for name in ("NOTICE", "LICENSE"):
            self.assertIn((notices.ROOT / name).read_text(), header)

    def test_distribution_contains_runtime_license_texts(self):
        data = notices.OUTPUT.read_text()
        for phrase in ("Meta Platforms", "Lucide Contributors", "Permission to use, copy",
                       "https://crates.io/api/v1/crates/option-ext/", "Mozilla Public License",
                       "Tauri Apps Contributors", "Mads Marquart", "Apache License"):
            self.assertIn(phrase, data)
