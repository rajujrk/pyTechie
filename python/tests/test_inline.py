"""Tests for Inline Function / Method (pytechie_inline.py) through the helper; needs jedi (tools venv)."""
import os
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
import pytechie_helper as h  # noqa: E402

GEO = '''import math

RATE = 2


def area(r):
    """Area."""
    sq = r * r
    return math.pi * sq * RATE


def double(x):
    return x * 2


def log(msg):
    print("log:", msg)


class Box:
    def __init__(self, w):
        self.w = w

    def size(self):
        return self.w * 2


def main():
    sq = 5
    a = area(sq + 1)
    b = double(a) + double(sq)
    log("done")
    box = Box(3)
    print(box.size())
    return area(2)
'''

USE = '''from geo import area, double

print(double(7))
v = area(1.5)
'''

BAD = '''import functools


def fact(n):
    return 1 if n < 2 else n * fact(n - 1)


def gen(xs):
    for x in xs:
        yield x


def early(x):
    if x:
        return 1
    return 2


@functools.lru_cache
def cached(x):
    return x


callbacks = [early]
print(early(1), gen([1]), fact(3), cached(1))
'''


@unittest.skipUnless(h.jedi, "jedi is not installed")
class InlineTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.root = os.path.realpath(self.dir.name)
        for name, text in (("geo.py", GEO), ("use.py", USE), ("bad.py", BAD)):
            with open(os.path.join(self.root, name), "w", encoding="utf-8") as f:
                f.write(text)

    def tearDown(self):
        self.dir.cleanup()

    def p(self, fname, line, column, **kw):
        path = os.path.join(self.root, fname)
        with open(path, encoding="utf-8") as f:
            return {"source": f.read(), "path": path, "root": self.root, "line": line, "column": column, **kw}

    def files(self, r):
        return {os.path.basename(k): v for k, v in r["files"].items()}

    def test_target(self):
        self.assertEqual(h.inline_target(self.p("geo.py", 6, 5)), {"kind": "function", "name": "area", "atCall": False})
        self.assertTrue(h.inline_target(self.p("geo.py", 30, 9))["atCall"])
        self.assertEqual(h.inline_target(self.p("geo.py", 29, 5)), {"kind": "variable"})

    def test_all_calls_rename_clashing_locals_and_fix_imports(self):
        r = h.inline_function(self.p("geo.py", 6, 5, mode="all"))
        self.assertEqual((r["inlined"], r["skipped"], r["removed"]), (3, [], True))
        geo, use = self.files(r)["geo.py"], self.files(r)["use.py"]
        self.assertNotIn("def area", geo)
        # main() has its own `sq`: the function's local is renamed; a complex argument is assigned first
        self.assertIn("    sq = 5\n    r = sq + 1\n    sq_1 = r * r\n    a = math.pi * sq_1 * RATE\n", geo)
        self.assertIn("    sq_1 = 2 * 2\n    return math.pi * sq_1 * RATE\n", geo)
        # the other module gets the imports the body needs, and no longer imports area
        self.assertTrue(use.startswith("from geo import double\nfrom geo import RATE\nimport math\n"))
        self.assertIn("sq = 1.5 * 1.5\nv = math.pi * sq * RATE\n", use)

    def test_expression_functions_procedures_and_methods(self):
        r = h.inline_function(self.p("geo.py", 12, 5, mode="all"))
        self.assertIn("    b = (a * 2) + (sq * 2)\n", self.files(r)["geo.py"])
        self.assertEqual(self.files(r)["use.py"], "from geo import area\n\nprint(7 * 2)\nv = area(1.5)\n")
        r = h.inline_function(self.p("geo.py", 16, 5, mode="all"))
        self.assertIn('    print("log:", "done")\n', self.files(r)["geo.py"])
        r = h.inline_function(self.p("geo.py", 24, 9, mode="all"))
        geo = self.files(r)["geo.py"]
        self.assertIn("    print(box.w * 2)\n", geo)
        self.assertIn("        self.w = w\n\n\ndef main():", geo)  # the method is gone, the spacing stays

    def test_this_call_only_keeps_the_function(self):
        r = h.inline_function(self.p("geo.py", 30, 9, mode="this"))
        geo = self.files(r)["geo.py"]
        self.assertEqual((r["inlined"], r["removed"]), (1, False))
        self.assertIn("def area(r):", geo)
        self.assertIn("    return area(2)\n", geo)

    def test_function_at_the_top_of_a_file(self):
        src = "def twice(n):\n    return n * 2\n\n\ndef total(xs):\n    return sum(twice(x) for x in xs) + twice(10)\n"
        path = os.path.join(self.root, "top.py")
        with open(path, "w", encoding="utf-8") as f:
            f.write(src)
        r = h.inline_function({"source": src, "path": path, "root": self.root, "line": 1, "column": 5, "mode": "all"})
        self.assertEqual(self.files(r)["top.py"], "def total(xs):\n    return sum((x * 2) for x in xs) + (10 * 2)\n")

    def test_refusals(self):
        for line, reason in ((4, "calls itself"), (8, "generator"), (13, "more than one place"), (20, "decorated")):
            with self.assertRaisesRegex(Exception, reason):
                h.inline_function(self.p("bad.py", line, 5, mode="all"))


if __name__ == "__main__":
    unittest.main()
