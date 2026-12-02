"""Tests for pytechie_refactor.py through the helper's methods (need jedi: run with the tools venv)."""
import os
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
import pytechie_helper as h  # noqa: E402

GEO = '''def area(w, h=1, *, unit="m"):
    """Area — ünïcode in the docstring."""
    return w * h


class Box:
    def __init__(self, w, h):
        self.w, self.h = w, h

    def scale(self, k, extra=0):
        return Box(self.w * k + extra, self.h * k)
'''

USE = '''from geo import area, Box

s = "é"; print(area(2, 3), area(area(1), h=2), area(4, unit="cm"))
b = Box(1, 2).scale(3)
args = (1, 2)
print(area(*args))
'''


@unittest.skipUnless(h.jedi, "jedi is not installed")
class RefactorTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.root = os.path.realpath(self.dir.name)
        for name, text in (("geo.py", GEO), ("use.py", USE)):
            with open(os.path.join(self.root, name), "w", encoding="utf-8") as f:
                f.write(text)

    def tearDown(self):
        self.dir.cleanup()

    def p(self, fname, **kw):
        path = os.path.join(self.root, fname)
        with open(path, encoding="utf-8") as f:
            return {"source": f.read(), "path": path, "root": self.root, **kw}

    def test_extract_variable_method_and_inline(self):
        src = "def f(w, h):\n    total = w * h + 2\n    return total * 3\n\nx = f(2, 3)\nprint(x)\n"
        base = {"source": src, "path": os.path.join(self.root, "m.py"), "root": self.root}
        out = h.refactor({**base, "kind": "extract_variable", "new_name": "prod", "line": 2, "column": 12, "until_line": 2, "until_column": 17})
        self.assertIn("    prod = w * h\n    total = prod + 2\n", next(iter(out.values())))
        out = h.refactor({**base, "kind": "extract_method", "new_name": "compute", "line": 2, "column": 4, "until_line": 3, "until_column": 20})
        self.assertIn("def compute(w, h):", next(iter(out.values())))
        out = h.refactor({**base, "kind": "inline", "line": 5, "column": 0})
        self.assertIn("print(f(2, 3))", next(iter(out.values())))
        with self.assertRaisesRegex(Exception, "Cannot inline a function"):
            h.refactor({**base, "kind": "inline", "line": 1, "column": 4})

    def test_expressions_innermost_first(self):
        e = h.expressions({"source": "y = len(items) + 1\n", "line": 1, "column": 9})
        self.assertEqual([x["text"] for x in e], ["items", "len(items)", "len(items) + 1"])
        self.assertEqual((e[0]["line"], e[0]["column"], e[0]["endColumn"]), (1, 8, 13))

    def test_signature_of_function_and_method(self):
        sig = h.signature(self.p("use.py", line=3, column=16))
        self.assertEqual(sig["name"], "area")
        self.assertEqual([(q["name"], q["kind"], q["default"]) for q in sig["params"]],
                         [("w", "normal", None), ("h", "normal", "1"), ("unit", "kwonly", '"m"')])
        m = h.signature(self.p("geo.py", line=10, column=9))
        self.assertEqual((m["name"], m["self"]["name"], [q["name"] for q in m["params"]]), ("scale", "self", ["k", "extra"]))

    def test_change_signature_rewrites_definition_and_calls(self):
        r = h.change_signature(self.p("use.py", line=3, column=16, name="surface", params=[
            {"name": "w", "old": "w", "kind": "normal"},
            {"name": "scale", "old": None, "kind": "normal", "callValue": "1.0"},
            {"name": "height", "old": "h", "kind": "normal", "default": "1"},
            {"name": "unit", "old": "unit", "kind": "kwonly", "default": '"m"'}]))
        geo, use = r["files"][os.path.join(self.root, "geo.py")], r["files"][os.path.join(self.root, "use.py")]
        self.assertIn('def surface(w, scale, height=1, *, unit="m"):', geo)
        self.assertIn("    return w * height\n", geo)  # the renamed parameter follows in the body
        self.assertIn("from geo import surface, Box", use)
        # positions on the line after the non-ASCII "é" are right; the nested call is rewritten too
        self.assertIn('s = "é"; print(surface(2, 1.0, 3), surface(surface(1, 1.0), 1.0, height=2), surface(4, 1.0, unit="cm"))', use)
        self.assertEqual(r["calls"], 4)
        self.assertEqual([(s["line"], s["reason"]) for s in r["skipped"]], [(6, "unpacks *args / **kwargs")])

    def test_dropping_a_defaulted_parameter_names_the_later_arguments(self):
        src = "def f(a, b=2, c=3):\n    return a + b + c\n\nf(1, 5, 6)\nf(1)\n"
        base = {"source": src, "path": os.path.join(self.root, "k.py"), "root": self.root}
        r = h.change_signature({**base, "line": 1, "column": 4, "params": [
            {"name": "a", "old": "a", "kind": "normal"},
            {"name": "b", "old": "b", "kind": "normal", "default": "2"},
            {"name": "c", "old": "c", "kind": "normal", "default": "3"},
            {"name": "d", "old": None, "kind": "kwonly", "default": None, "callValue": "True"}]})
        out = next(iter(r["files"].values()))
        self.assertIn("def f(a, b=2, c=3, *, d):", out)
        self.assertIn("f(1, 5, 6, d=True)\nf(1, d=True)\n", out)
        r = h.change_signature({**base, "line": 1, "column": 4, "params": [
            {"name": "a", "old": "a", "kind": "normal"}, {"name": "c", "old": "c", "kind": "normal", "default": "3"}]})
        self.assertIn("f(1, 6)\nf(1)\n", next(iter(r["files"].values())))

    def test_constructor_reorders_class_calls(self):
        r = h.change_signature(self.p("geo.py", line=7, column=9, params=[
            {"name": "h", "old": "h", "kind": "normal"}, {"name": "w", "old": "w", "kind": "normal"},
            {"name": "d", "old": None, "kind": "normal", "default": "0"}]))
        geo, use = r["files"][os.path.join(self.root, "geo.py")], r["files"][os.path.join(self.root, "use.py")]
        self.assertIn("def __init__(self, h, w, d=0):", geo)
        self.assertIn("return Box(self.h * k, self.w * k + extra)", geo)
        self.assertIn("b = Box(2, 1).scale(3)", use)

    def test_overriding_methods_follow(self):
        src = ("class Shape:\n    def area(self, scale):\n        return 0\n\n\n"
               "class Square(Shape):\n    def area(self, scale):\n        return 4 * scale\n\n\n"
               "class Odd(Shape):\n    def area(self, scale, extra):\n        return extra\n\n\n"
               "print(Square().area(3))\n")
        path = os.path.join(self.root, "shapes.py")
        with open(path, "w", encoding="utf-8") as f:
            f.write(src)
        r = h.change_signature({"source": src, "path": path, "root": self.root, "line": 2, "column": 9, "params": [
            {"name": "factor", "old": "scale", "kind": "normal"},
            {"name": "unit", "old": None, "kind": "normal", "callValue": '"m"'}]})
        out = r["files"][path]
        self.assertIn("class Square(Shape):\n    def area(self, factor, unit):\n        return 4 * factor\n", out)
        self.assertIn("    def area(self, scale, extra):\n", out)  # different parameters: left alone
        self.assertIn('print(Square().area(3, "m"))', out)  # a call through the override follows
        self.assertEqual((r["overrides"], r["differentOverrides"]), (["Square.area"], ["Odd.area"]))

    def test_invalid_signature_is_refused(self):
        with self.assertRaisesRegex(Exception, "not valid Python"):
            h.change_signature(self.p("use.py", line=3, column=16, params=[
                {"name": "h", "old": "h", "kind": "normal", "default": "1"}, {"name": "w", "old": "w", "kind": "normal"}]))
        with self.assertRaisesRegex(Exception, "must go in this order"):
            h.change_signature(self.p("use.py", line=3, column=16, params=[
                {"name": "unit", "old": "unit", "kind": "kwonly", "default": '"m"'}, {"name": "w", "old": "w", "kind": "normal"}]))
        with self.assertRaisesRegex(Exception, "needs a default value"):
            h.change_signature(self.p("use.py", line=3, column=16, params=[
                {"name": "w", "old": "w", "kind": "normal"}, {"name": "z", "old": None, "kind": "normal"}]))


if __name__ == "__main__":
    unittest.main()
