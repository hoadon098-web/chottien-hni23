"""Test cho scripts/release_tools.py: python3 -m unittest discover -s tests/scripts -v"""

import contextlib
import io
import json
import re
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts"))

import release_tools as rt  # noqa: E402


def write_repo(tmp: Path, version: str) -> None:
    for d in ("src/js", "worker/src", "release-notes"):
        (tmp / d).mkdir(parents=True, exist_ok=True)
    (tmp / "src/js/app-version.js").write_text(f'const APP_VERSION = "{version}";\n', encoding="utf-8")
    (tmp / "worker/src/00-version.js").write_text('import "../../src/js/app-version.js";\n', encoding="utf-8")
    (tmp / "worker/src/index.js").write_text('service: "hni23-gateway", version: GATEWAY_VERSION\n', encoding="utf-8")
    (tmp / f"release-notes/{version}.md").write_text(f"## Điểm mới {version}\n\n- Một\n", encoding="utf-8")


class VersionTests(unittest.TestCase):
    def test_parse_and_compare(self):
        self.assertEqual(rt.parse_version("V12.4"), (12, 4))
        self.assertGreater(rt.parse_version("V13.0"), rt.parse_version("V12.5"))
        with self.assertRaises(ValueError):
            rt.parse_version("12.4")

    def test_repo_has_single_version_source(self):
        self.assertEqual(rt.version_source_errors(), [])

    def test_detects_handwritten_gateway_version(self):
        with tempfile.TemporaryDirectory() as td:
            tmp = Path(td)
            write_repo(tmp, "V19.5")
            self.assertEqual(rt.version_source_errors(tmp), [])
            (tmp / "worker/src/index.js").write_text('service: "hni23-gateway", version: "V19.5"\n', encoding="utf-8")
            errs = rt.version_source_errors(tmp)
            self.assertEqual(len(errs), 1)
            self.assertIn("/api/health", errs[0])

    def test_bump_required_only_for_app_code(self):
        self.assertEqual(rt.bump_errors("V12.4", "V12.4", ["README.md", "tests/core.test.js", ".github/workflows/ci-deploy.yml"]), [])
        self.assertEqual(len(rt.bump_errors("V12.4", "V12.4", ["src/js/04-data-mutations.js"])), 1)
        self.assertEqual(len(rt.bump_errors("V12.4", "V12.3", ["worker/hni23-gateway.js"])), 1)
        self.assertEqual(rt.bump_errors("V12.4", "V12.5", ["src/html/body.html"]), [])
        self.assertEqual(rt.bump_errors("V12.5", "V13.0", ["src/css/02-base.css"]), [])

    def test_cli_check_version_passes_on_repo(self):
        self.assertEqual(rt.main(["check-version"]), 0)

    def test_user_guide_names_current_version(self):
        version = re.search(r'APP_VERSION\s*=\s*"([^"]+)"', (ROOT / "src/js/app-version.js").read_text(encoding="utf-8")).group(1)
        guide = (ROOT / "HUONG_DAN_SU_DUNG.md").read_text(encoding="utf-8")
        self.assertIn(f"**Phiên bản áp dụng hiện tại:** `{version}`", guide,
                      "Đọc lại HUONG_DAN_SU_DUNG.md, bổ sung thay đổi cách dùng rồi sửa số phiên bản ở đầu file")

    def test_cli_check_version_detects_mismatch_and_base_ref_bump(self):
        with tempfile.TemporaryDirectory() as td:
            tmp = Path(td)
            write_repo(tmp, "V19.5")

            with mock.patch.object(rt, "ROOT", tmp):
                self.assertEqual(rt.main(["check-version"]), 0)

                (tmp / "release-notes/V19.5.md").unlink()
                self.assertEqual(rt.main(["check-version"]), 1)
                write_repo(tmp, "V19.5")

                def fake_git_bumped(*args):
                    if args[0] == "show":
                        return 'const APP_VERSION = "V19.4";\n'
                    if args[0] == "diff":
                        return "src/js/app-version.js\n"
                    raise AssertionError(args)

                with mock.patch.object(rt, "_git", side_effect=fake_git_bumped):
                    self.assertEqual(rt.main(["check-version", "--base-ref", "origin/master"]), 0)

                def fake_git_unbumped(*args):
                    if args[0] == "show":
                        return 'const APP_VERSION = "V19.5";\n'
                    if args[0] == "diff":
                        return "src/js/app-version.js\n"
                    raise AssertionError(args)

                with mock.patch.object(rt, "_git", side_effect=fake_git_unbumped):
                    self.assertEqual(rt.main(["check-version", "--base-ref", "origin/master"]), 1)

                def fake_git_docs_only(*args):
                    if args[0] == "show":
                        return 'const APP_VERSION = "V19.5";\n'
                    if args[0] == "diff":
                        return "README.md\nCHANGELOG.md\n"
                    raise AssertionError(args)

                with mock.patch.object(rt, "_git", side_effect=fake_git_docs_only):
                    self.assertEqual(rt.main(["check-version", "--base-ref", "origin/master"]), 0)

    def test_parse_version_rejects_minor_above_5(self):
        self.assertEqual(rt.parse_version("V19.5"), (19, 5))
        self.assertEqual(rt.parse_version("V20.0"), (20, 0))
        for bad in ("V19.6", "V19.10", "V19.06", "V19.5.0", "V-1.0", ""):
            with self.subTest(bad=bad):
                with self.assertRaises(ValueError):
                    rt.parse_version(bad)

    def test_cli_check_version_rejects_invalid_minor_in_all_modes(self):
        with tempfile.TemporaryDirectory() as td:
            tmp = Path(td)
            write_repo(tmp, "V19.6")

            with mock.patch.object(rt, "ROOT", tmp):
                buf = io.StringIO()
                with contextlib.redirect_stdout(buf):
                    rc = rt.main(["check-version"])
                self.assertEqual(rc, 1)
                self.assertIn("::error::", buf.getvalue())

                def fake_git_app_changed(*args):
                    if args[0] == "show":
                        return 'const APP_VERSION = "V19.4";\n'
                    if args[0] == "diff":
                        return "src/js/app-version.js\n"
                    raise AssertionError(args)

                buf = io.StringIO()
                with mock.patch.object(rt, "_git", side_effect=fake_git_app_changed), contextlib.redirect_stdout(buf):
                    rc = rt.main(["check-version", "--base-ref", "origin/master"])
                self.assertEqual(rc, 1)
                self.assertIn("::error::", buf.getvalue())

                def fake_git_docs_only(*args):
                    if args[0] == "show":
                        return 'const APP_VERSION = "V19.4";\n'
                    if args[0] == "diff":
                        return "README.md\n"
                    raise AssertionError(args)

                buf = io.StringIO()
                with mock.patch.object(rt, "_git", side_effect=fake_git_docs_only), contextlib.redirect_stdout(buf):
                    rc = rt.main(["check-version", "--base-ref", "origin/master"])
                self.assertEqual(rc, 1)
                self.assertIn("::error::", buf.getvalue())

                # Valid head (V19.5) with invalid base_ver (V19.6) fails cleanly if app code changed, passes on docs-only
                write_repo(tmp, "V19.5")

                def fake_git_bad_base_app(*args):
                    if args[0] == "show":
                        return 'const APP_VERSION = "V19.6";\n'
                    if args[0] == "diff":
                        return "src/js/app-version.js\n"
                    raise AssertionError(args)

                buf = io.StringIO()
                with mock.patch.object(rt, "_git", side_effect=fake_git_bad_base_app), contextlib.redirect_stdout(buf):
                    rc = rt.main(["check-version", "--base-ref", "origin/master"])
                self.assertEqual(rc, 1)
                self.assertIn("::error::", buf.getvalue())

                def fake_git_bad_base_docs(*args):
                    if args[0] == "show":
                        return 'const APP_VERSION = "V19.6";\n'
                    if args[0] == "diff":
                        return "README.md\n"
                    raise AssertionError(args)

                buf = io.StringIO()
                with mock.patch.object(rt, "_git", side_effect=fake_git_bad_base_docs), contextlib.redirect_stdout(buf):
                    rc = rt.main(["check-version", "--base-ref", "origin/master"])
                self.assertEqual(rc, 0)


class ReleaseNotesTests(unittest.TestCase):
    README = "# X\n\n## Điểm mới V12.4\n\n- Một\n- Hai\n\n## Điểm mới V12.3\n\n- Cũ\n"

    def test_extracts_only_requested_section(self):
        self.assertEqual(rt.extract_release_notes(self.README, "V12.4"), "- Một\n- Hai\n")
        self.assertEqual(rt.extract_release_notes(self.README, "V12.3"), "- Cũ\n")

    def test_missing_section_fails(self):
        with self.assertRaises(RuntimeError):
            rt.extract_release_notes(self.README, "V12.5")

    def test_repo_has_current_version_notes(self):
        self.assertGreater(len(rt.resolve_release_notes(rt.read_versions()["app"])), 50)

    def test_resolve_release_notes_prefers_version_file_then_changelog(self):
        with tempfile.TemporaryDirectory() as td:
            tmp = Path(td)
            write_repo(tmp, "V19.5")
            (tmp / "CHANGELOG.md").write_bytes(
                "\ufeff# Changelog\n\n## Điểm mới V19.5\n\n- Trùng\n\n## Điểm mới V19.3\n\n- Cũ\n".encode("utf-8"))
            self.assertEqual(rt.resolve_release_notes("V19.5", tmp), "- Một\n")
            self.assertEqual(rt.resolve_release_notes("V19.3", tmp), "- Cũ\n")
            with self.assertRaises(RuntimeError):
                rt.resolve_release_notes("V99.0", tmp)
            (tmp / "release-notes/V19.5.md").write_text("## Điểm mới V19.5\n\n", encoding="utf-8")
            (tmp / "CHANGELOG.md").unlink()
            with self.assertRaises(RuntimeError):
                rt.resolve_release_notes("V19.5", tmp)

    def test_repo_old_versions_still_resolve(self):
        for ver, text in (("V23.5", "slotOf"), ("V19.4", "23h tới 24h"), ("V19.3", "chottien-hni23"), ("V11.0", "Tối giản bảng kê mệnh giá")):
            with self.subTest(ver=ver):
                self.assertIn(text, rt.resolve_release_notes(ver))
        with tempfile.TemporaryDirectory() as td:
            out_file = Path(td) / "notes.md"
            self.assertEqual(rt.main(["release-notes", "--version", "V19.3", "--out", str(out_file)]), 0)
            self.assertEqual(out_file.read_text(encoding="utf-8"), rt.resolve_release_notes("V19.3"))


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
