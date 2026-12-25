"""在隔离的 Git 仓库中验证发布后主线同步，全程不访问 GitHub。"""
import json
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import release


class MainSyncTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        folder = Path(tmp.name).resolve()
        self.root = folder / "project"
        self.origin = folder / "origin.git"
        for extra, path in (([], self.root), (["--bare"], self.origin)):
            subprocess.run(["git", "init", "-q", "-b", "main", *extra, path], check=True)
        for attr, value in (("ROOT", self.root), ("ORIGINS", {str(self.origin)})):
            change = patch.object(release, attr, value)
            change.start()
            self.addCleanup(change.stop)
        api = patch.object(release, "get", return_value=json.dumps({"tag_name": "v1.2.3"}))
        self.get = api.start()
        self.addCleanup(api.stop)
        git = release.git
        git("config", "user.name", "Test")
        git("config", "user.email", "test@example.invalid")
        git("config", "commit.gpgsign", "false")
        git("config", "tag.gpgsign", "false")
        git("remote", "add", "origin", str(self.origin))
        git("commit", "-qm", "base", "--allow-empty")
        self.base = git("rev-parse", "HEAD")
        git("push", "-q", "-u", "origin", "main")
        git("switch", "-qc", "release/v1.2.3")
        (self.root / "README.md").write_text("v1.2.3")
        git("add", "README.md")
        git("commit", "-qm", "release")
        self.commit = git("rev-parse", "HEAD")
        git("tag", "-a", "v1.2.3", "-m", "release")
        git("push", "-q", "origin", "HEAD", "refs/tags/v1.2.3")
        git("tag", "-a", "local-only", "-m", "private")
        git("config", "push.followTags", "true")

    def sync(self):
        release.sync_main("1.2.3", self.commit)

    def remote(self, ref):
        return release.git("ls-remote", "origin", ref).split("\t")[0]

    def test_only_main_advances_and_local_branch_switches(self):
        tag = self.remote("refs/tags/v1.2.3")
        self.sync()
        self.assertEqual(release.git("branch", "--show-current"), "main")
        for ref in ("main", "origin/main", "release/v1.2.3"):
            self.assertEqual(release.git("rev-parse", ref), self.commit)
        self.assertEqual(self.remote("refs/heads/main"), self.commit)
        self.assertEqual(self.remote("refs/tags/v1.2.3"), tag)
        self.assertEqual(self.remote("refs/tags/local-only"), "")
        self.assertEqual(release.git("status", "--porcelain"), "")

    def test_resume_when_push_already_succeeded(self):
        release.git("push", "-q", "--no-follow-tags", "origin", "HEAD:main")
        self.sync()
        self.assertEqual(release.git("rev-parse", "main"), self.commit)
        self.assertEqual(release.git("branch", "--show-current"), "main")

    def test_local_divergence_stops_before_push(self):
        release.git("switch", "-q", "main")
        release.git("commit", "--allow-empty", "-qm", "unpublished")
        local = release.git("rev-parse", "HEAD")
        release.git("switch", "-q", "release/v1.2.3")
        with self.assertRaisesRegex(ValueError, "本地 main"):
            self.sync()
        self.assertEqual(self.remote("refs/heads/main"), self.base)
        self.assertEqual(release.git("rev-parse", "main"), local)

    def test_remote_divergence_cannot_be_overwritten(self):
        other = release.git("commit-tree", "HEAD^{tree}", "-p", self.base, "-m", "other")
        release.git("push", "-q", "origin", f"{other}:refs/heads/main")
        with self.assertRaisesRegex(ValueError, "远端 main"):
            self.sync()
        self.assertEqual(self.remote("refs/heads/main"), other)
        self.assertEqual(release.git("branch", "--show-current"), "release/v1.2.3")

    def test_main_in_another_worktree_stops_before_push(self):
        release.git("worktree", "add", "-q", str(self.root.parent / "other"), "main")
        with self.assertRaisesRegex(ValueError, "工作区使用"):
            self.sync()
        self.assertEqual(self.remote("refs/heads/main"), self.base)

    def test_rejected_push_keeps_release_checked_out(self):
        hook = self.origin / "hooks/pre-receive"
        hook.parent.mkdir(exist_ok=True)
        release.git("--git-dir", str(self.origin), "config", "core.hooksPath", str(hook.parent))
        hook.write_text("#!/bin/sh\nexit 1\n")
        hook.chmod(0o700)
        with self.assertRaises(subprocess.CalledProcessError):
            self.sync()
        self.assertEqual(release.git("branch", "--show-current"), "release/v1.2.3")
        self.assertEqual(release.git("rev-parse", "main"), self.base)
        self.assertEqual(self.remote("refs/heads/main"), self.base)

    def test_dirty_tree_wrong_remote_or_stale_release_cannot_push(self):
        draft = self.root / "draft"
        draft.write_text("local edits")
        with self.assertRaisesRegex(ValueError, "未提交"):
            self.sync()
        self.assertEqual(draft.read_text(), "local edits")
        draft.unlink()
        self.get.return_value = json.dumps({"tag_name": "v1.2.4"})
        with self.assertRaisesRegex(ValueError, "最新正式版"):
            self.sync()
        release.git("remote", "set-url", "--push", "origin", str(self.root / "other.git"))
        with self.assertRaisesRegex(ValueError, "origin"):
            self.sync()
        self.assertEqual(self.remote("refs/heads/main"), self.base)
