"""Test cho scripts/gen_firebase_rules.py: python3 -m unittest discover -s tests/scripts -v"""

import contextlib
import io
import json
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts"))
sys.path.insert(0, str(ROOT))

import gen_firebase_rules as gfr  # noqa: E402
import build as build_mod  # noqa: E402


class GenFirebaseRulesTests(unittest.TestCase):
    def test_repo_rules_are_in_sync_with_source(self):
        self.assertEqual(gfr.main(["--check"]), 0)
        src_compiled = gfr.compile_rules_file()
        self.assertEqual((ROOT / "src" / "firebase.rules.json").read_text(encoding="utf-8"), src_compiled)
        self.assertEqual((ROOT / "firebase.rules.json").read_text(encoding="utf-8"), src_compiled)

    def test_macro_expansion_nested_and_parameterized(self):
        rendered = gfr.render_rules_text({
            "$defs": {
                "isMgr": "auth != null",
                "nodeVal(maxLen)": "newData.isString() && newData.val().length <= {{maxLen}}",
                "writeRule": "{{isMgr}} && {{nodeVal(500)}}"
            },
            "rules": {
                "a": {
                    ".write": "{{writeRule}}",
                    ".validate": "{{nodeVal(42)}}"
                }
            }
        })
        parsed = json.loads(rendered)
        self.assertNotIn("$defs", parsed)
        self.assertEqual(parsed["rules"]["a"][".write"], "auth != null && newData.isString() && newData.val().length <= 500")
        self.assertEqual(parsed["rules"]["a"][".validate"], "newData.isString() && newData.val().length <= 42")

    def test_error_on_missing_macro_cycle_arity_and_unclosed_syntax(self):
        with self.assertRaisesRegex(ValueError, "khong ton tai"):
            gfr.render_rules_text({"$defs": {}, "rules": {"a": "{{missing}}"}})

        with self.assertRaisesRegex(ValueError, "vong lap"):
            gfr.render_rules_text({"$defs": {"a": "{{b}}", "b": "{{a}}"}, "rules": {"x": "{{a}}"}})

        with self.assertRaisesRegex(ValueError, "vong lap"):
            gfr.render_rules_text({"$defs": {"unused": "{{unused}}"}, "rules": {"x": "true"}})

        with self.assertRaisesRegex(ValueError, "tham so"):
            gfr.render_rules_text({"$defs": {"m(x)": "{{x}}"}, "rules": {"a": "{{m}}"}})

        with self.assertRaisesRegex(ValueError, "tham so"):
            gfr.render_rules_text({"$defs": {"m(x)": "{{x}}"}, "rules": {"a": "{{m(1, 2)}}"}})

        with self.assertRaisesRegex(ValueError, "chua duoc mo rong"):
            gfr.render_rules_text({"$defs": {}, "rules": {"a": "{{bad syntax"}})

        with self.assertRaisesRegex(ValueError, "Trung ten macro"):
            gfr.render_rules_text({"$defs": {"a": "1", "a(x)": "{{x}}"}, "rules": {"x": "true"}})

    def test_cli_check_detects_stale_and_sync_writes_both(self):
        with tempfile.TemporaryDirectory() as td:
            tmp = Path(td)
            src = tmp / "src.json"
            out = tmp / "out.json"
            root_out = tmp / "root_out.json"
            src.write_text(json.dumps({"$defs": {"ok": "auth != null"}, "rules": {"k": {".read": "{{ok}}"}}}), encoding="utf-8")

            buf = io.StringIO()
            with contextlib.redirect_stderr(buf):
                rc = gfr.main(["--src", str(src), "--out", str(out), "--root-out", str(root_out), "--check"])
            self.assertEqual(rc, 1)

            with contextlib.redirect_stdout(io.StringIO()):
                rc = gfr.main(["--src", str(src), "--out", str(out), "--root-out", str(root_out)])
            self.assertEqual(rc, 0)
            self.assertEqual(json.loads(out.read_text(encoding="utf-8"))["rules"]["k"][".read"], "auth != null")
            self.assertEqual(out.read_text(encoding="utf-8"), root_out.read_text(encoding="utf-8"))

            with contextlib.redirect_stdout(io.StringIO()):
                self.assertEqual(gfr.main(["--src", str(src), "--out", str(out), "--root-out", str(root_out), "--check"]), 0)

            root_out.write_text('{"rules":{}}\n', encoding="utf-8")
            with contextlib.redirect_stderr(io.StringIO()):
                self.assertEqual(gfr.main(["--src", str(src), "--out", str(out), "--root-out", str(root_out), "--check"]), 1)
            with contextlib.redirect_stdout(io.StringIO()):
                self.assertEqual(gfr.main(["--src", str(src), "--out", str(out), "--root-out", str(root_out), "--no-root-rules", "--check"]), 0)

    def test_build_py_ci_fails_on_rules_mismatch(self):
        with tempfile.TemporaryDirectory() as td:
            out_dir = Path(td) / "web_test"
            with mock.patch.dict(os.environ, {"CI": "1"}), \
                 mock.patch.object(gfr, "sync_firebase_rules", return_value=(["src/firebase.rules.json"], "{}")):
                with self.assertRaisesRegex(RuntimeError, "Firebase Rules chua khop"):
                    build_mod.build(out_arg=str(out_dir), run_verify=False)


if __name__ == "__main__":
    unittest.main()
