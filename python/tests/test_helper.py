"""Tests for pytechie_helper.py (AST features always; jedi features when available)."""
import os
import sys
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
import pytechie_helper as h  # noqa: E402

SRC = '''import os
import numpy as np
from sklearn.model_selection import train_test_split

class Model:
    size = 3
    def fit(self, x):
        return x

    @property
    def name(self):
        return "m"

def test_fit():
    assert Model().fit(1) == 1

if __name__ == "__main__":
    print(os.getcwd())
'''


class HelperTest(unittest.TestCase):
    def test_outline(self):
        o = h.outline({"source": SRC})
        names = [i["name"] for i in o["items"]]
        self.assertEqual(names, ["Model", "test_fit"])
        kinds = {c["name"]: c["kind"] for c in o["items"][0]["children"]}
        self.assertEqual(kinds, {"size": "field", "fit": "method", "name": "property"})
        self.assertEqual(o["mainLine"], 17)
        self.assertEqual(o["tests"], [{"name": "test_fit", "line": 14}])

    def test_outline_syntax_error(self):
        o = h.outline({"source": "def f(:\n  pass"})
        self.assertEqual(o["error"]["line"], 1)

    def test_imports(self):
        mods = [i["module"] for i in h.imports({"source": SRC})]
        self.assertEqual(mods, ["os", "numpy", "sklearn"])

    @unittest.skipIf(h.jedi is None, "jedi not installed")
    def test_complete_and_definition(self):
        src = "import os\nos.pa"
        labels = [c["label"] for c in h.complete({"source": src, "line": 2, "column": 5})]
        self.assertIn("path", labels)
        src2 = "def area(r):\n    return r\narea(2)"
        d = h.definition({"source": src2, "line": 3, "column": 1})
        self.assertEqual(d[0]["line"], 1)

    @unittest.skipIf(h.jedi is None, "jedi not installed")
    def test_rename(self):
        import tempfile
        with tempfile.TemporaryDirectory() as d:
            p = os.path.join(d, "m.py")
            src = "value = 1\nprint(value)\n"
            open(p, "w").write(src)
            changes = h.rename({"source": src, "path": p, "root": d, "line": 1, "column": 0, "new_name": "total"})
            self.assertEqual(list(changes.values())[0], "total = 1\nprint(total)\n")


    @unittest.skipIf(h.jedi is None, "jedi not installed")
    def test_inherited_members_follow_bases_across_modules(self):
        import tempfile
        d = tempfile.mkdtemp()
        with open(os.path.join(d, "base.py"), "w") as f:
            f.write("class Root:\n    def hello(self):\n        pass\n    flag = 1\n\nclass Base(Root):\n    def run(self):\n        pass\n")
        src = "from base import Base\n\nclass Child(Base):\n    def run(self):\n        return 2\n"
        r = h.inherited({"source": src, "path": os.path.join(d, "child.py"), "root": d})
        # run is overridden by Child; hello and flag come from Root through Base
        self.assertEqual([(m["name"], m["from"]) for m in r["Child@3"]], [("hello", "Root"), ("flag", "Root")])


if __name__ == "__main__":
    unittest.main()
