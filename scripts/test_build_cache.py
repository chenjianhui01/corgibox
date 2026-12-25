import fcntl
import hashlib
import json
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import build_cache
import release


class CacheTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve() / "project"
        self.root.mkdir()
        subprocess.run(["git", "init", "-q"], cwd=self.root, check=True)
        self.debug = self.file("src-tauri/target/debug/deps/test", b"a" * 65536)
        self.optimized = self.file("src-tauri/target/release/build/data")
        self.dist = self.file("dist/index.html")
        self.kept = [self.file(name) for name in (
            "src-tauri/target/release/bundle/macos/CorgiBox.app/binary",
            "src-tauri/target/release/bundle/app.dmg", "src-tauri/src/main.rs",
            "src-tauri/binaries/vision-ocr", "node_modules/react/index.js",
            "github-token.txt", "src/main.tsx",
        )]

    def file(self, name, body=b"sample"):
        path = self.root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(body)
        return path

    def test_daily_only_when_over_limit(self):
        build_cache.clean("prune", self.root)
        self.assertTrue(self.debug.exists())
        build_cache.clean("prune", self.root, limit=build_cache.size(self.debug))
        self.assertFalse(self.debug.exists())
        self.assertTrue(self.optimized.exists())
        self.assertTrue(self.dist.exists())

    def test_explicit_clean_is_scoped_and_repeatable(self):
        vite = self.file("node_modules/.vite/deps/cache")
        schemas = self.file("src-tauri/gen/schemas/desktop.json")
        for _ in range(2):
            build_cache.clean("clean", self.root)
        self.assertFalse(any(p.exists() for p in (vite, schemas, self.debug, self.optimized, self.dist)))
        self.assertTrue(all(p.read_bytes() == b"sample" for p in self.kept))

    def test_cross_target_lock_cache_and_installers(self):
        cross = self.file("src-tauri/target/x86_64-apple-darwin/release/deps/x")
        keep = self.file("src-tauri/target/installers/Intel.dmg")
        with (cross.parent.parent / ".cargo-lock").open("wb") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            with self.assertRaises(BlockingIOError):
                build_cache.clean("clean", self.root)
            self.assertTrue(cross.exists() and self.debug.exists())
        build_cache.clean("clean", self.root)
        self.assertFalse(cross.exists())
        self.assertTrue(keep.exists())

    def test_locked_build_retains_both_profiles(self):
        with (self.optimized.parent.parent / ".cargo-lock").open("wb") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            with self.assertRaises(BlockingIOError):
                build_cache.clean("clean", self.root)
        self.assertTrue(self.debug.exists() and self.optimized.exists())

    def test_no_following_external_directories(self):
        external = self.root.parent / "other"
        external.mkdir()
        (self.root / "node_modules/.vite").symlink_to(external)
        with self.assertRaises(ValueError):
            build_cache.clean("clean", self.root)
        self.assertTrue(self.debug.exists() and external.exists())

    def test_tracked_files_block_all_deletion(self):
        subprocess.run(["git", "add", "dist/index.html"], cwd=self.root, check=True)
        with self.assertRaises(ValueError):
            build_cache.clean("clean", self.root)
        self.assertTrue(self.debug.exists() and self.dist.exists())


class ReleaseTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name).resolve() / "repo"
        root.mkdir()
        folder = root.parent / "corgibox-release"
        folder.mkdir()
        dmg = folder / "CorgiBox-v1.2.3-macos-arm64.dmg"
        dmg.write_bytes(b"test dmg")
        self.checksum = folder / (dmg.name + ".sha256")
        self.checksum.write_text(hashlib.sha256(dmg.read_bytes()).hexdigest() + "  " + dmg.name + "\n")
        assets = [dict(name=f.name, state="uploaded", size=f.stat().st_size,
                       digest="sha256:" + hashlib.sha256(f.read_bytes()).hexdigest())
                  for f in (dmg, self.checksum)]
        self.info = dict(tag_name="v1.2.3", draft=False, prerelease=False, published_at="today", assets=assets)
        intel = folder / "CorgiBox-v1.2.3-macos-x86_64.dmg"
        intel.write_bytes(b"intel test dmg")
        self.intel_sum = folder / (intel.name + ".sha256")
        self.intel_sum.write_text(hashlib.sha256(intel.read_bytes()).hexdigest() + "  " + intel.name + "\n")
        for f in (intel, self.intel_sum):
            assets.append(dict(name=f.name, state="uploaded", size=f.stat().st_size,
                               digest="sha256:" + hashlib.sha256(f.read_bytes()).hexdigest()))
        self.commit = "abc"
        self.cleanup = self.mock("clean")
        self.sync = self.mock("sync_main")
        self.mock("ROOT", new=root)
        self.mock("release_context", return_value=("1.2.3", "abc"))
        self.mock("get", side_effect=self.get)

    def mock(self, attr, **kwargs):
        p = patch.object(release, attr, **kwargs)
        self.addCleanup(p.stop)
        return p.start()

    def get(self, url):
        if "/commits/" in url:
            return json.dumps({"sha": self.commit})
        return json.dumps(self.info)

    def test_publish_then_automatic_cleanup(self):
        release.finish(["/usr/bin/true"])
        self.sync.assert_called_once_with("1.2.3", "abc")
        self.cleanup.assert_called_once_with("clean")

    def test_verify_is_read_only_unless_sync_requested(self):
        release.finish([])
        self.sync.assert_not_called()
        release.finish([], sync=True)
        self.sync.assert_called_once_with("1.2.3", "abc")

    def test_sync_failure_retains_cache_for_retry(self):
        self.sync.side_effect = ValueError("分支已变化")
        with self.assertRaisesRegex(ValueError, "已发布并校验通过"):
            release.finish(["/usr/bin/true"])
        self.cleanup.assert_not_called()
        self.sync.side_effect = None
        release.finish([], sync=True)
        self.cleanup.assert_called_once_with("clean")

    def test_failed_command_retains_cache(self):
        with self.assertRaises(subprocess.CalledProcessError):
            release.finish(["/usr/bin/false"])
        self.sync.assert_not_called()
        self.cleanup.assert_not_called()

    def test_draft_prerelease_or_missing_asset_retains_cache(self):
        for update in (dict(draft=True), dict(prerelease=True), dict(assets=[])):
            with patch.dict(self.info, update), self.assertRaises(ValueError):
                release.finish([], sync=True)
        self.sync.assert_not_called()
        self.cleanup.assert_not_called()

    def test_missing_intel_package_retains_cache(self):
        with patch.dict(self.info, assets=self.info["assets"][:2]), self.assertRaises(ValueError):
            release.finish([])
        self.cleanup.assert_not_called()

    def test_wrong_digest_or_commit_retains_cache(self):
        with patch.dict(self.info["assets"][0], digest="bad"), self.assertRaises(ValueError):
            release.finish([])
        self.commit = "different"
        with self.assertRaises(ValueError):
            release.finish([])
        self.cleanup.assert_not_called()

    def test_missing_intel_checksum_retains_cache_until_retry(self):
        with patch.dict(self.info, assets=self.info["assets"][:-1]), self.assertRaises(ValueError):
            release.finish([])
        self.cleanup.assert_not_called()
        release.finish([])
        self.cleanup.assert_called_once_with("clean")
