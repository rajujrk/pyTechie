"""Tests for Move (pytechie_move.py) through the helper; needs jedi (tools venv)."""
import os
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
import pytechie_helper as h  # noqa: E402

CORE = '''import math
from collections import OrderedDict

LIMIT = 10


def helper(x):
    return math.sqrt(x) + LIMIT


# Scales a value.
def scale(x, k=2):
    return helper(x) * k


class Store(OrderedDict):
    pass


def run():
    return scale(4) + len(Store())
'''

APP = '''from pkg.core import scale, run
import pkg.core

print(scale(1), run(), pkg.core.scale(2), pkg.core.LIMIT)
'''

UTIL = '''from pkg.core import scale


def twice(v):
    return scale(v) * 2
'''


@unittest.skipUnless(h.jedi, "jedi is not installed")
class MoveTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.root = os.path.realpath(self.dir.name)
        os.makedirs(os.path.join(self.root, "pkg"))
        for name, text in (("pkg/__init__.py", ""), ("pkg/core.py", CORE), ("pkg/util.py", UTIL), ("app.py", APP)):
            with open(os.path.join(self.root, name), "w", encoding="utf-8") as f:
                f.write(text)
        self.core = os.path.join(self.root, "pkg", "core.py")

    def tearDown(self):
        self.dir.cleanup()

    def p(self, **kw):
        return {"source": CORE, "path": self.core, "root": self.root, "line": 13, "column": 4, **kw}

    def rel(self, r):
        return {os.path.relpath(k, self.root): v for k, v in r["files"].items()}

    def test_info(self):
        i = h.move_info(self.p())
        self.assertEqual(i["selected"], "scale")
        self.assertEqual([s["name"] for s in i["symbols"]], ["LIMIT", "helper", "scale", "Store", "run"])

    def test_move_into_an_existing_module_updates_every_import(self):
        r = h.move_symbols(self.p(names=["scale", "Store"], target=os.path.join(self.root, "pkg", "util.py")))
        f = self.rel(r)
        # the new module: the code with its comment, the imports it needs, no import of itself
        self.assertEqual(f["pkg/util.py"], "from collections import OrderedDict\nfrom pkg.core import helper\n\n\ndef twice(v):\n    return scale(v) * 2\n\n\n"
                                           "# Scales a value.\ndef scale(x, k=2):\n    return helper(x) * k\n\n\nclass Store(OrderedDict):\n    pass\n")
        # the old module imports back what it still uses
        self.assertIn("from pkg.util import Store\nfrom pkg.util import scale\n", f["pkg/core.py"])
        self.assertNotIn("def scale", f["pkg/core.py"])
        # elsewhere: from-imports and module.attribute uses follow
        self.assertEqual(f["app.py"], "from pkg.core import run\nimport pkg.core\nfrom pkg.util import scale\nimport pkg.util\n\n"
                                      "print(scale(1), run(), pkg.util.scale(2), pkg.core.LIMIT)\n")
        self.assertIn("circular import", r["note"])

    def test_move_into_a_new_module(self):
        target = os.path.join(self.root, "pkg", "limits.py")
        r = h.move_symbols(self.p(names=["LIMIT"], target=target))
        f = self.rel(r)
        self.assertTrue(r["created"])
        self.assertEqual(f["pkg/limits.py"], "LIMIT = 10\n")
        self.assertIn("from pkg.limits import LIMIT\n", f["pkg/core.py"])
        self.assertIn("pkg.limits.LIMIT", f["app.py"])

    def test_refusals(self):
        with self.assertRaisesRegex(Exception, "already"):
            h.move_symbols(self.p(names=["run"], target=self.core))
        with open(os.path.join(self.root, "pkg", "other.py"), "w", encoding="utf-8") as fh:
            fh.write("def run():\n    pass\n")
        with self.assertRaisesRegex(Exception, "already has run"):
            h.move_symbols(self.p(names=["run"], target=os.path.join(self.root, "pkg", "other.py")))
        with self.assertRaisesRegex(Exception, "does not exist"):
            h.move_symbols(self.p(names=["run"], target=os.path.join(self.root, "nope", "x.py")))


if __name__ == "__main__":
    unittest.main()
