"""Test cho scripts/pipeline.py: python3 -m unittest discover -s tests/scripts -v"""

import sys
import tempfile
import unittest
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts"))

import pipeline as pl  # noqa: E402


class PipelinePackagingTests(unittest.TestCase):
    def test_package_release_zips_excludes_build_tool_and_secret_artifacts(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            ver = "V19.5"
            web_dir = root / f"web_{ver}"
            web_dir.mkdir(parents=True)
            (web_dir / "index.html").write_text("<html>ok</html>", encoding="utf-8")
            (web_dir / "sw.js").write_text("self.skipWaiting();", encoding="utf-8")
            (web_dir / ".DS_Store").write_bytes(b"junk")

            # Valid source files that MUST be included
            (root / "src/js").mkdir(parents=True)
            (root / "src/js/app-version.js").write_text('const APP_VERSION = "V19.5";\n', encoding="utf-8")
            (root / "worker/src").mkdir(parents=True)
            (root / "worker/src/index.js").write_text("export default {};\n", encoding="utf-8")
            (root / "README.md").write_text("# App\n", encoding="utf-8")

            # Excluded directories & files that MUST NOT leak into CPY_*.zip
            for rel in (
                "web_V19.4/index.html",
                ".agents/teamwork/handoff.md",
                ".wrangler/state/kv.sqlite",
                "worker/.wrangler/tmp/bundle.js",
                "node_modules/pkg/index.js",
                "dist/old.zip",
                ".git/config",
                "__pycache__/x.pyc",
                ".pytest_cache/README.md",
                "PROJECT.md",
                "TEST_INFRA.md",
                "TEST_READY.md",
                "debug.log",
                "tests/rules/database-debug.log",
                ".DS_Store",
                "src/._appledouble",
                ".env",
                ".env.local",
                "worker/.env.production",
            ):
                p = root / rel
                p.parent.mkdir(parents=True, exist_ok=True)
                p.write_text("sensitive_or_build", encoding="utf-8")

            out_dir = root / "out_zips"
            web_zip, cpy_zip = pl.package_release_zips(ver, out_dir, root=root)

            with zipfile.ZipFile(web_zip, "r") as zf:
                self.assertEqual(sorted(zf.namelist()), ["index.html", "sw.js"])

            with zipfile.ZipFile(cpy_zip, "r") as zf:
                names = sorted(zf.namelist())
            self.assertEqual(
                names,
                [
                    "CPY/README.md",
                    "CPY/src/js/app-version.js",
                    "CPY/worker/src/index.js",
                ],
            )

    def test_build_cloudflare_deploy_cmd_uses_workers_assets(self):
        cmd_default = pl.build_cloudflare_deploy_cmd({}, Path("/tmp/web_V19.5"))
        self.assertEqual(
            cmd_default,
            [
                "npx",
                "--yes",
                "wrangler@4",
                "deploy",
                "--name",
                "chottien",
                "--assets",
                "/tmp/web_V19.5",
                "--compatibility-date",
                "2026-12-07",
            ],
        )
        cmd_custom = pl.build_cloudflare_deploy_cmd({"CLOUDFLARE_WEB_WORKER": "my-worker"}, Path("/tmp/web_V19.5"))
        self.assertIn("--name", cmd_custom)
        self.assertEqual(cmd_custom[cmd_custom.index("--name") + 1], "my-worker")
        self.assertNotIn("pages", cmd_custom)


class SmokeSelectionTests(unittest.TestCase):
    def test_smoke_tier10_ids_exist_and_are_unique(self):
        import re
        src = (ROOT / "tests" / "e2e" / "tier10_v195.py").read_text(encoding="utf-8")
        all_ids = set(re.findall(r'\(\s*"(T10-[A-Z0-9-]+)"\s*,', src))
        self.assertGreaterEqual(len(all_ids), 50)
        ids = list(pl.E2E_SMOKE_TIER10_IDS)
        self.assertEqual(len(ids), len(set(ids)), "ID smoke Tier 10 bị trùng")
        missing = [i for i in ids if i not in all_ids]
        self.assertEqual(missing, [], f"ID smoke Tier 10 không có trong tier10_v195.py: {missing}")
        f24 = set(re.findall(r'\(\s*"(T10-[A-Z0-9-]+)"\s*,\s*"[^"]*\bF24\b', src))
        self.assertTrue(f24, "Không tìm thấy bài Tier 10 gắn F24")
        self.assertEqual(sorted(set(ids) & f24), [], "Bài F24 đã chạy ở bước smoke F24, đừng chạy lại")


if __name__ == "__main__":
    unittest.main()
