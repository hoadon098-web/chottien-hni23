"""V21.0: mọi module tierN được import trong run_e2e.py phải có trong TIER_MODULES,
để chạy tuần tự và chạy song song (--workers) luôn dùng cùng một danh sách tier."""
import ast
import re
import unittest
from pathlib import Path

RUN_E2E = Path(__file__).resolve().parents[1] / "e2e" / "run_e2e.py"


class RunE2ERegistryTests(unittest.TestCase):
    def setUp(self):
        self.tree = ast.parse(RUN_E2E.read_text(encoding="utf-8"))

    def _tier_modules(self):
        for node in self.tree.body:
            if isinstance(node, ast.Assign) and any(getattr(t, "id", "") == "TIER_MODULES" for t in node.targets):
                return {k.value: v.id for k, v in zip(node.value.keys, node.value.values)}
        self.fail("Thiếu TIER_MODULES trong run_e2e.py")

    def test_every_imported_tier_is_registered(self):
        imported = {a.name for n in self.tree.body if isinstance(n, ast.Import) for a in n.names if re.match(r"tier\d+_", a.name)}
        registered = self._tier_modules()
        self.assertEqual(imported, set(registered.values()))
        for num, mod in registered.items():
            self.assertTrue(mod.startswith(f"tier{num}_"), f"{num} -> {mod}")
        files = {p.stem for p in RUN_E2E.parent.glob("tier*_*.py")}
        self.assertEqual(files, imported, "Có file tier*.py chưa được đưa vào run_e2e.py")

    def test_no_second_hardcoded_tier_table(self):
        src = RUN_E2E.read_text(encoding="utf-8")
        self.assertNotIn("tier1_features.get_checks()", src)


if __name__ == "__main__":
    unittest.main()
