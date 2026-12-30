import sys
import tempfile
import time
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from settings_store import Store, _mtime_matches


class BackupPruneTests(unittest.TestCase):
    def test_mtime_comparison_tolerates_js_rounding(self):
        current = 1795591837520049900
        rounded = 1795591837520050000
        self.assertTrue(_mtime_matches(rounded, current))
        self.assertFalse(_mtime_matches(current + 10_000_000, current))

    def test_prune_handles_mixed_named_and_unnamed_backups(self):
        with tempfile.TemporaryDirectory() as tmp:
            store = Store(tmp)
            backup_dir = store.backup_dir
            named = backup_dir / "persona-20200101-000000-000.txt"
            unnamed = backup_dir / "persona-legacy.txt"
            named.write_text("old", encoding="utf-8")
            unnamed.write_text("legacy", encoding="utf-8")
            time.sleep(0.01)
            # The unnamed file exercises the timestamp fallback; this used to
            # raise because one datetime was aware and one was naive.
            store._prune("persona", keep=1)
            self.assertTrue(named.exists() or unnamed.exists())
            self.assertEqual(len(list(backup_dir.glob("persona-*"))), 1)


if __name__ == "__main__":
    unittest.main()
