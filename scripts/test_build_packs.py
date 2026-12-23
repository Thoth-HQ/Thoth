import tempfile
import unittest
from pathlib import Path
from unittest.mock import MagicMock

if __package__:
    from .build_packs import build_packs
else:
    from build_packs import build_packs


class PackCleanupTests(unittest.TestCase):
    def test_only_full_rebuild_prunes_stale_regular_packs(self):
        conn = MagicMock()
        conn.execute.return_value.fetchone.return_value = {"pack_identity": "test"}
        conn.execute.return_value.fetchall.return_value = [
            {"deck_id": 1, "slug": "active", "content_version": 2}
        ]
        with tempfile.TemporaryDirectory() as tmp:
            directory = Path(tmp).resolve()
            stale = [directory / "old-deck.v1.json", directory / "active.v1.json"]
            other = directory / "notes.json"
            for path in [*stale, other, directory / "bad_slug.v2.json"]:
                path.touch()
            link = directory / "linked.v2.json"
            link.symlink_to(other)
            folder = directory / "folder.v2.json"
            folder.mkdir()

            build_packs(conn, directory, {"active"})
            self.assertTrue(all(path.exists() for path in stale))
            build_packs(conn, directory, set())
            self.assertFalse(any(path.exists() for path in stale))
            self.assertTrue(link.is_symlink())
            self.assertTrue(folder.is_dir())
            for name in ["active.v2.json", "manifest.json", "notes.json", "bad_slug.v2.json"]:
                self.assertTrue((directory / name).is_file())
