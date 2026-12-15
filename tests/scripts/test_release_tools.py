"""Test cho scripts/release_tools.py: python3 -m unittest discover -s tests/scripts -v"""

import json
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts"))

import release_tools as rt  # noqa: E402


class VersionTests(unittest.TestCase):
    def test_parse_and_compare(self):
        self.assertEqual(rt.parse_version("V12.4"), (12, 4))
        self.assertGreater(rt.parse_version("V13.0"), rt.parse_version("V12.5"))
        with self.assertRaises(ValueError):
            rt.parse_version("12.4")

    def test_repo_versions_are_consistent(self):
        versions = rt.read_versions()
        self.assertEqual(rt.version_consistency_errors(versions), [], versions)

    def test_consistency_detects_stale_worker(self):
        errs = rt.version_consistency_errors({"app": "V12.5", "worker_header": "V12.5", "worker_health": "V12.4", "worker_package": "V12.5"})
        self.assertEqual(len(errs), 1)
        self.assertIn("/api/health", errs[0])

    def test_bump_required_only_for_app_code(self):
        self.assertEqual(rt.bump_errors("V12.4", "V12.4", ["README.md", "tests/core.test.js", ".github/workflows/ci-deploy.yml"]), [])
        self.assertEqual(len(rt.bump_errors("V12.4", "V12.4", ["src/js/04-data-mutations.js"])), 1)
        self.assertEqual(len(rt.bump_errors("V12.4", "V12.3", ["worker/hni23-gateway.js"])), 1)
        self.assertEqual(rt.bump_errors("V12.4", "V12.5", ["src/html/body.html"]), [])
        self.assertEqual(rt.bump_errors("V12.5", "V13.0", ["src/css/02-base.css"]), [])


class ReleaseNotesTests(unittest.TestCase):
    README = "# X\n\n## Điểm mới V12.4\n\n- Một\n- Hai\n\n## Điểm mới V12.3\n\n- Cũ\n"

    def test_extracts_only_requested_section(self):
        self.assertEqual(rt.extract_release_notes(self.README, "V12.4"), "- Một\n- Hai\n")
        self.assertEqual(rt.extract_release_notes(self.README, "V12.3"), "- Cũ\n")

    def test_missing_section_fails(self):
        with self.assertRaises(RuntimeError):
            rt.extract_release_notes(self.README, "V12.5")

    def test_repo_readme_has_current_version_notes(self):
        ver = rt.read_versions()["app"]
        notes = rt.extract_release_notes((ROOT / "README.md").read_text(encoding="utf-8"), ver)
        self.assertGreater(len(notes), 50)


class PostDeployCheckTests(unittest.TestCase):
    def make_getter(self, html_ver="V12.4", sw_ver="V12.4", gw_ver="V12.4", gw_status=200):
        calls = []

        def getter(url):
            calls.append(url)
            self.assertIn("deploy_check=", url)
            if "/api/health" in url:
                return gw_status, json.dumps({"ok": gw_status == 200, "version": gw_ver})
            if url.split("?")[0].endswith("/sw.js"):
                return 200, f'const CACHE = "hni23-{sw_ver}";'
            return 200, f"<title>Chốt Tiền ({html_ver})</title>"
        getter.calls = calls
        return getter

    def test_all_good(self):
        g = self.make_getter()
        self.assertEqual(rt.check_site_once("https://web/", "V12.4", "https://gw", getter=g), [])
        self.assertEqual(len(g.calls), 3)

    def test_old_page_detected(self):
        probs = rt.check_site_once("https://web", "V12.4", None, getter=self.make_getter(html_ver="V12.3", sw_ver="V12.3"))
        self.assertEqual(len(probs), 2)
        self.assertIn("V12.3", probs[0])

    def test_gateway_wrong_version_or_down(self):
        self.assertEqual(len(rt.check_site_once("https://web", "V12.4", "https://gw", getter=self.make_getter(gw_ver="V12.3"))), 1)
        self.assertEqual(len(rt.check_site_once("https://web", "V12.4", "https://gw", getter=self.make_getter(gw_status=500))), 1)

    def test_gateway_skipped_when_not_given(self):
        g = self.make_getter(gw_status=500)
        self.assertEqual(rt.check_site_once("https://web", "V12.4", None, getter=g), [])
        self.assertFalse(any("/api/health" in c for c in g.calls))


class MiscTests(unittest.TestCase):
    def test_semver_and_sdk_version(self):
        self.assertGreater(rt.semver_tuple("13.10.0"), rt.semver_tuple("13.4.0"))
        self.assertRegex(rt.app_firebase_sdk_version(), r"^\d+\.\d+\.\d+$")

    def test_telegram_request_shape(self):
        req = rt.build_telegram_request("TOKEN", "-100", "x" * 5000)
        self.assertEqual(req.full_url, "https://api.telegram.org/botTOKEN/sendMessage")
        body = json.loads(req.data.decode("utf-8"))
        self.assertEqual(body["chat_id"], "-100")
        self.assertEqual(len(body["text"]), 4000)

    def test_telegram_skips_without_secrets(self):
        import os
        saved = {k: os.environ.pop(k, None) for k in ("TELEGRAM_BOT_TOKEN", "TELEGRAM_CHAT_ID")}
        try:
            self.assertEqual(rt.main(["telegram", "--text", "hi"]), 0)
        finally:
            for k, v in saved.items():
                if v is not None:
                    os.environ[k] = v



class PreviewTests(unittest.TestCase):
    HTML = ('<html><head><title>Chốt tiền</title></head><body class="cloud-gate-locked"><p>x</p>'
            '<script id="hni23-cloud-config" type="application/json">{"apiKey":"REAL","databaseURL":"https://real.firebaseio.com"}</script></body></html>')

    def test_preview_without_test_project_drops_real_cloud(self):
        out, mode = rt.make_preview_html(self.HTML, "42", "")
        self.assertEqual(mode, "local")
        self.assertNotIn("REAL", out)
        self.assertIn('type="application/json">{}</script>', out)
        self.assertIn("BẢN XEM THỬ PR #42", out)
        self.assertIn("<title>[THỬ] Chốt tiền", out)

    def test_preview_with_test_project(self):
        cfg = json.dumps({"apiKey": "TEST", "databaseURL": "https://test-proj.firebaseio.com", "projectId": "test-proj"})
        out, mode = rt.make_preview_html(self.HTML, "7", cfg)
        self.assertEqual(mode, "test-project")
        self.assertNotIn("REAL", out)
        self.assertIn("test-proj.firebaseio.com", out)
        self.assertIn("Firebase THỬ", out)

    def test_preview_rejects_bad_config(self):
        with self.assertRaises(ValueError):
            rt.make_preview_html(self.HTML, "7", '{"apiKey": ""}')

if __name__ == "__main__":
    unittest.main()
