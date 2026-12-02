"""Tests for Sync Python Requirements (pytechie_reqsync.py) with a fixed set of installed packages."""
import os
import sys
import tempfile
import unittest
from unittest import mock

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
import pytechie_reqsync as rs  # noqa: E402

INSTALLED = {"requests": ("requests", "2.32.3"), "pyyaml": ("PyYAML", "6.0.2"), "numpy": ("numpy", "2.1.0")}
REQS = '# runtime\n-r base.txt\n--index-url https://example.invalid/simple\nrequests>=2.0  # http\nPyYAML ; python_version >= "3.8"\ngone==1.0\n'


class ReqSyncTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.root = self.dir.name
        self.req = os.path.join(self.root, "requirements.txt")
        with open(self.req, "w", encoding="utf-8") as f:
            f.write(REQS)
        os.makedirs(os.path.join(self.root, "mypkg"))
        open(os.path.join(self.root, "mypkg", "__init__.py"), "w").close()
        with open(os.path.join(self.root, "app.py"), "w", encoding="utf-8") as f:
            f.write("import json\nimport numpy as np\nimport requests\nfrom mypkg import x\nfrom . import sibling\n")
        self.patch = mock.patch.object(rs, "installed", return_value=dict(INSTALLED))
        self.patch.start()

    def tearDown(self):
        self.patch.stop()
        self.dir.cleanup()

    def test_pins_listed_packages_and_keeps_everything_else(self):
        r = rs.sync(self.req, "==", False, self.root)
        self.assertEqual(r["text"], '# runtime\n-r base.txt\n--index-url https://example.invalid/simple\nrequests==2.32.3  # http\n'
                                    'PyYAML==6.0.2; python_version >= "3.8"\ngone==1.0\n')
        self.assertEqual((r["updated"], r["missing"], r["added"]), (["requests", "PyYAML"], ["gone"], []))

    def test_other_specifiers(self):
        self.assertIn("requests>=2.32.3  # http", rs.sync(self.req, ">=", False, self.root)["text"])
        self.assertIn("\nrequests  # http\n", rs.sync(self.req, "none", False, self.root)["text"])

    @unittest.skipUnless(hasattr(rs.metadata, "packages_distributions"), "needs Python 3.10+")
    def test_adds_imported_third_party_packages_only(self):
        with mock.patch.object(rs.metadata, "packages_distributions", return_value={"numpy": ["numpy"], "requests": ["requests"], "json": []}):
            r = rs.sync(self.req, "==", True, self.root)
        self.assertEqual(r["added"], ["numpy"])  # json is stdlib, mypkg is the project's own, requests is listed
        self.assertTrue(r["text"].endswith("numpy==2.1.0\n"))


if __name__ == "__main__":
    unittest.main()
