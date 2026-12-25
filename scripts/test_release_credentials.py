"""发布凭据与仓库边界，仅使用临时目录和模拟数据。"""
import os
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import release


class CredentialTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        root = Path(temp.name)
        self.repo = root / "repo"
        self.repo.mkdir()
        self.path = root / "private" / "github-token"
        self.path.parent.mkdir(mode=0o700)
        self.path.write_text("fixture-only\n")
        self.path.chmod(0o600)
        for mock in (patch.object(release, "TOKEN_FILE", self.path),
                     patch.object(release, "ROOT", self.repo),
                     patch.dict(os.environ, {"GITHUB_TOKEN": ""})):
            mock.start()
            self.addCleanup(mock.stop)

    def test_environment_precedes_private_file(self):
        self.assertEqual(release.github_token(), "fixture-only")
        os.environ["GITHUB_TOKEN"] = "fixture-env"
        self.assertEqual(release.github_token(), "fixture-env")

    def test_repository_token_is_never_a_fallback(self):
        self.path.unlink()
        (self.repo / "github-token.txt").write_text("fixture-only")
        with self.assertRaisesRegex(ValueError, "GITHUB_TOKEN"):
            release.github_token()

    def test_rejects_other_readers_and_links(self):
        self.path.parent.chmod(0o755)
        with self.assertRaisesRegex(ValueError, "0700"):
            release.github_token()
        self.path.parent.chmod(0o700)
        self.path.chmod(0o644)
        with self.assertRaisesRegex(ValueError, "0600"):
            release.github_token()
        self.path.chmod(0o600)
        other = self.repo / "copy"
        os.link(self.path, other)
        with self.assertRaises(ValueError):
            release.github_token()
        self.path.unlink()
        self.path.symlink_to(other)
        with self.assertRaises(ValueError):
            release.github_token()

    def test_no_header_injection_or_credential_in_arguments(self):
        with patch.object(subprocess, "check_output") as call:
            for invalid in ["fixture\nExtra: value", "fixture\rvalue", "two words"]:
                os.environ["GITHUB_TOKEN"] = invalid
                with self.assertRaises(ValueError):
                    release.get(release.API + "/releases/latest")
            os.environ["GITHUB_TOKEN"] = ""
            with self.assertRaises(ValueError):
                release.get("https://example.org/releases/latest")
            call.assert_not_called()
            release.get(release.API + "/releases/latest")
            args, kwargs = call.call_args
            self.assertNotIn("fixture-only", " ".join(args[0]))
            self.assertIn(b"fixture-only", kwargs["input"])


class IgnoreTests(unittest.TestCase):
    def test_private_files_stay_local(self):
        excluded = [
            "HANDOFF.md", ".env.local", "github-token.txt", "github-token",
            "signing-keychain-password", "cert/dev.keychain-db", "cert/local.p12",
            "key.p8", "a.pem", "dev.mobileprovision", "state.db", "state.db-wal",
            "data.sqlite3-shm", "clipboard.sqlite-journal",
        ]
        with tempfile.TemporaryDirectory() as tmp:
            subprocess.run(["git", "init", "-q"], cwd=tmp, check=True)
            Path(tmp, ".gitignore").write_bytes((release.ROOT / ".gitignore").read_bytes())
            paths = [*excluded, ".env.example", "src/main.tsx", "src-tauri/Cargo.lock"]
            output = subprocess.check_output(
                ["git", "-c", "core.excludesfile=/dev/null", "check-ignore", "--stdin"],
                input="\n".join(paths) + "\n", text=True, cwd=tmp)
            self.assertEqual(output.splitlines(), excluded)
