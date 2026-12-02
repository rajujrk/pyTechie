"""Tests for the completions jedi does not give (pytechie_complete.py)."""
import os
import sys
import tempfile
import time
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
import pytechie_complete as cm  # noqa: E402
import pytechie_helper as h  # noqa: E402


class ExportsTest(unittest.TestCase):
    def test_all_or_public_definitions(self):
        self.assertEqual(cm.module_exports("__all__ = ['a', '_b']\ndef a(): pass\ndef c(): pass\n"), [("a", "function")])
        got = cm.module_exports("import os\nfrom .core import Frame as DataFrame\nX = 1\nclass A: pass\ndef _p(): pass\n")
        self.assertEqual(got, [("DataFrame", "name"), ("X", "constant"), ("A", "class")])


class LibraryRootsTest(unittest.TestCase):
    def test_found_on_disk_without_running_the_interpreter(self):
        from unittest import mock
        with mock.patch.object(cm.subprocess, "run", side_effect=AssertionError("the interpreter was run")):
            stdlib, sites = cm._library_roots(sys.executable)
        self.assertTrue(os.path.isfile(os.path.join(stdlib, "os.py")))
        if sys.prefix != sys.base_prefix:  # in a venv: its own site-packages, for its version only
            self.assertEqual(sites, [os.path.join(sys.prefix, "lib", os.path.basename(stdlib), "site-packages")])


class RemoteLibsTest(unittest.TestCase):
    @unittest.skipUnless(h.jedi, "jedi is not installed")
    def test_a_docker_interpreter_completes_from_the_copied_libraries(self):
        import json
        with tempfile.TemporaryDirectory() as d:
            libs = os.path.join(d, "libs", "site-packages")
            os.makedirs(libs)
            with open(os.path.join(libs, "imagelib.py"), "w", encoding="utf-8") as f:
                f.write("def only_in_the_image():\n    pass\n")
            shim = os.path.join(d, "remote-interpreters", "abc", "bin", "python")
            os.makedirs(os.path.dirname(shim))
            open(shim, "w").close()  # never run: the libraries come from spec.json
            with open(os.path.join(d, "remote-interpreters", "abc", "spec.json"), "w", encoding="utf-8") as f:
                json.dump({"id": "abc", "type": "docker", "libs": [libs]}, f)
            self.assertEqual(cm.remote_libs(shim), [libs])
            got = h.complete({"source": "import imagelib\nimagelib.only", "path": os.path.join(d, "app.py"), "root": d,
                              "python": shim, "line": 2, "column": 13})
            self.assertIn("only_in_the_image", [c["label"] for c in got])
            self.assertEqual(cm._library_roots(shim)[1], [libs])


class CompleteTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.root = os.path.realpath(self.dir.name)
        os.makedirs(os.path.join(self.root, "pkg"))
        open(os.path.join(self.root, "pkg", "__init__.py"), "w").close()
        with open(os.path.join(self.root, "pkg", "orders.py"), "w", encoding="utf-8") as f:
            f.write("class OrderBook:\n    pass\n\n\ndef order_total(x):\n    return x\n")

    def tearDown(self):
        self.dir.cleanup()

    def more(self, source, line, column, **kw):
        return h.complete_more({"source": source, "path": os.path.join(self.root, "app.py"), "root": self.root,
                                "python": sys.executable, "line": line, "column": column, **kw})

    def test_auto_import_from_the_project_and_the_standard_library(self):
        items = self.more("import json\n\nx = Ord", 3, 7)
        first = items[0]
        self.assertEqual((first["label"], first["detail"]), ("OrderBook", "from pkg.orders"))
        self.assertEqual(first["importEdit"], {"line": 2, "column": 1, "text": "from pkg.orders import OrderBook\n"})
        for _ in range(100):  # the library index is built in the background
            items = self.more("import json\n\nx = Ordered", 3, 11)
            if any(i["detail"] == "from collections" for i in items):
                break
            time.sleep(0.2)
        od = next(i for i in items if i["label"] == "OrderedDict" and i["detail"] == "from collections")
        self.assertEqual(od["importEdit"]["text"], "from collections import OrderedDict\n")
        # an existing `from collections import ...` is extended instead
        od = next(i for i in self.more("from collections import deque\n\nOrderedD", 3, 8) if i["detail"] == "from collections")
        self.assertEqual(od["importEdit"], {"line": 1, "column": 30, "text": ", OrderedDict"})

    def test_auto_import_skips_defined_names_attributes_and_strings(self):
        self.assertFalse([i for i in self.more("from pkg.orders import OrderBook\n\nx = Ord", 3, 7) if i["label"] == "OrderBook"])
        self.assertEqual(self.more("x = obj.Ord", 1, 11), [])
        self.assertEqual(self.more('x = "Ord', 1, 8), [])

    @unittest.skipUnless(h.jedi, "jedi is not installed")
    def test_override_and_dunder_methods(self):
        src = "class Base:\n    def run(self, n: int) -> int:\n        return n\n\n\nclass Child(Base):\n    def ru\n"
        items = self.more(src, 7, 10)
        run = next(i for i in items if i["label"] == "run")
        self.assertEqual(run["insert"], "run(self, n: int) -> int:\n\treturn super().run(n)$0")
        self.assertIn("__repr__", [i["label"] for i in items])

    def test_docstrings_and_noqa(self):
        doc = 'def f(alpha, beta):\n    """Do it.\n\n    :param \n    :\n    \n    """\n'
        self.assertEqual([i["label"] for i in self.more(doc, 4, 11)], ["alpha", "beta"])
        self.assertIn("return", [i["label"] for i in self.more(doc, 5, 5)])
        self.assertIn("Args:", [i["label"] for i in self.more(doc, 6, 4)])
        codes = [i["label"] for i in self.more("import os  # noqa: F4", 1, 21)]
        if codes:  # needs ruff in the tools environment
            self.assertIn("F401", codes)


if __name__ == "__main__":
    unittest.main()
