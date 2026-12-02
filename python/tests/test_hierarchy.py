"""Tests for the call and type hierarchies (pytechie_hierarchy.py); needs jedi (tools venv)."""
import os
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
import pytechie_helper as h  # noqa: E402

SHAPES = '''class Shape:
    def area(self):
        return 0


class Square(Shape):
    def area(self):
        return helper(4)


def helper(n):
    return n * n
'''

APP = '''from pkg.shapes import Shape, Square, helper
import pkg.shapes as ps


class Cube(Square):
    pass


class Other(ps.Square):
    pass


def total(items):
    t = sum(helper(i) for i in items)
    return t + helper(1)


print(helper(3), total([1, 2]))
'''


@unittest.skipUnless(h.jedi, "jedi is not installed")
class HierarchyTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.root = os.path.realpath(self.dir.name)
        os.makedirs(os.path.join(self.root, "pkg"))
        for name, text in (("pkg/__init__.py", ""), ("pkg/shapes.py", SHAPES), ("app.py", APP)):
            with open(os.path.join(self.root, name), "w", encoding="utf-8") as f:
                f.write(text)

    def tearDown(self):
        self.dir.cleanup()

    def p(self, rel, line, column, **kw):
        path = os.path.join(self.root, rel)
        with open(path, encoding="utf-8") as f:
            return {"source": f.read(), "path": path, "root": self.root, "line": line, "column": column, **kw}

    def test_callers_grouped_by_caller(self):
        r = h.call_hierarchy(self.p("pkg/shapes.py", 11, 5))
        self.assertEqual(r["root"]["name"], "helper")
        got = {(i["name"], i["kind"], tuple(i["calls"])) for i in r["items"]}
        self.assertEqual(got, {("total", "function", (14, 15)), ("app", "module", (18,)), ("Square.area", "method", (8,))})
        # expanding a caller: who calls total()
        total = next(i for i in r["items"] if i["name"] == "total")
        up = h.call_hierarchy(self.p("pkg/shapes.py", 11, 5, target={"path": total["path"], "line": total["line"], "name": "total"}))
        self.assertEqual([(i["name"], i["kind"]) for i in up["items"]], [("app", "module")])

    def test_callees(self):
        r = h.call_hierarchy(self.p("app.py", 14, 5, mode="callees"))
        self.assertEqual({(i["name"], i["kind"]) for i in r["items"]}, {("builtins.sum", "library"), ("pkg.shapes.helper", "function")})

    def test_type_hierarchy_supers_and_subs(self):
        t = h.type_hierarchy(self.p("pkg/shapes.py", 1, 7))
        self.assertEqual(t["root"]["name"], "Shape")
        square = t["subs"][0]
        self.assertEqual(square["name"], "Square")
        self.assertEqual(sorted(c["name"] for c in square["children"]), ["Cube", "Other"])  # `ps.Square` resolves too
        t = h.type_hierarchy(self.p("app.py", 5, 7))
        self.assertEqual(t["supers"][0]["name"], "pkg.shapes.Square")
        self.assertEqual(t["supers"][0]["children"][0]["name"], "pkg.shapes.Shape")
        self.assertEqual(t["subs"], [])


if __name__ == "__main__":
    unittest.main()
