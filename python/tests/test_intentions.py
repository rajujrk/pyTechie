"""Tests for the Alt+Enter context actions (pytechie_intentions.py) through the helper methods.

The caret is written as "‸" in each source; `do` removes it, applies the intention and returns the text.
"""
import os
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
import pytechie_helper as h  # noqa: E402

CARET = "‸"


def _params(src, **kw):
    before = src[: src.index(CARET)]
    line = before.count("\n") + 1
    column = len(before) - (before.rfind("\n") + 1)
    return {"source": src.replace(CARET, ""), "line": line, "column": column, **kw}


def ids(src, **kw):
    return [i["id"] for i in h.intentions(_params(src, **kw))]


def do(src, intention_id, **kw):
    return h.apply_intention({**_params(src, **kw), "id": intention_id})


class IntentionTest(unittest.TestCase):
    def test_flip_and_negate_comparison(self):
        self.assertEqual(do("ok = a ‸< b + 1\n", "flip_comparison")["text"], "ok = b + 1 > a\n")
        self.assertEqual(do("if x ‸== 1:\n    pass\n", "negate_comparison")["text"], "if not x != 1:\n    pass\n")
        self.assertEqual(do("if not x ‸== 1:\n    pass\n", "negate_comparison")["text"], "if x != 1:\n    pass\n")
        self.assertNotIn("flip_comparison", ids("ok = a ‸in b\n"))

    def test_demorgan_keeps_precedence(self):
        self.assertEqual(do("ok = a > 0 ‸and not b\n", "demorgan")["text"], "ok = not (a <= 0 or b)\n")
        self.assertEqual(do("ok = z and not (a ‸or b)\n", "demorgan")["text"], "ok = z and (not a and not b)\n")

    def test_fstring_from_format_percent_and_concat(self):
        self.assertEqual(do('msg = "{} has {n:>3} items, {0.name!r}".format(us‸er, n=len(xs))\n', "convert_to_fstring")["text"],
                         'msg = f"{user} has {len(xs):>3} items, {user.name!r}"\n')
        self.assertEqual(do('msg = "%s: %.2f%%" % (na‸me, ratio)\n', "convert_to_fstring")["text"], 'msg = f"{name}: {ratio:.2f}%"\n')
        self.assertEqual(do("msg = 'id=' + str(i‸d) + ' {ok}'\n", "convert_to_fstring")["text"], "msg = f'id={id} {{ok}}'\n")
        # an argument with the same quote would break the f-string on older Pythons: not offered
        self.assertNotIn("convert_to_fstring", ids('msg = "{}".format(d["k‸ey"])\n'))

    def test_quotes_and_copy(self):
        self.assertEqual(do("s = 'he‸llo'\n", "toggle_quotes")["text"], 's = "hello"\n')
        self.assertNotIn("toggle_quotes", ids("s = 'say \"hi‸\"'\n"))
        self.assertEqual(do("s = 'tab\\t‸x'\n", "copy_string_literal"), {"clipboard": "tab\tx"})

    def test_collections_and_dicts(self):
        self.assertEqual(do("xs = [1‸]\n", "convert_to_tuple")["text"], "xs = (1,)\n")
        self.assertEqual(do("xs = (1, ‸2)\n", "convert_to_set")["text"], "xs = {1, 2}\n")
        self.assertNotIn("convert_to_list", ids("for a, ‸b in pairs:\n    pass\n"))  # a for-target, not a literal
        self.assertEqual(do('d = {"a": 1, "b‸": x + 1}\n', "dict_literal_to_call")["text"], "d = dict(a=1, b=x + 1)\n")
        self.assertNotIn("dict_literal_to_call", ids('d = {"class‸": 1}\n'))
        self.assertEqual(do("d = di‸ct(a=1, b=[2])\n", "dict_call_to_literal")["text"], 'd = {"a": 1, "b": [2]}\n')

    def test_invert_split_and_join_if(self):
        src = "def f(x):\n    if x ‸> 0:\n        # positive\n        a = 1\n    else:\n        a = 2\n    return a\n"
        self.assertEqual(do(src, "invert_if")["text"],
                         "def f(x):\n    if x <= 0:\n        a = 2\n    else:\n        # positive\n        a = 1\n    return a\n")
        src = "if a an‸d b and c:\n    go()\n"
        out = do(src, "split_if")["text"]
        self.assertEqual(out, "if a:\n    if b and c:\n        go()\n")
        self.assertEqual(do(out.replace("if a:", "if ‸a:"), "join_if")["text"], "if a and b and c:\n    go()\n")
        self.assertNotIn("invert_if", ids("if x‸:\n    a()\nelif y:\n    b()\nelse:\n    c()\n"))

    def test_statement_rewrites(self):
        self.assertEqual(do("def f():\n    sq = lam‸bda x, k=2: x ** k\n", "lambda_to_function")["text"], "def f():\n    def sq(x, k=2):\n        return x ** k\n")
        self.assertEqual(do("v = a if o‸k else b\n", "ternary_to_if")["text"], "if ok:\n    v = a\nelse:\n    v = b\n")
        self.assertEqual(do("ys = [x * 2 for x i‸n xs if x]\n", "comprehension_to_loop")["text"],
                         "ys = []\nfor x in xs:\n    if x:\n        ys.append(x * 2)\n")
        self.assertEqual(do("def g(xs):\n    fo‸r x in xs:\n        yield x\n", "for_to_yield_from")["text"], "def g(xs):\n    yield from xs\n")

    def test_docstring_formats(self):
        src = "class A:\n    def m‸ove(self, dx, *, dy=0):\n        return dx\n"
        r = do(src, "generate_docstring")
        self.assertEqual(r["text"], 'class A:\n    def move(self, dx, *, dy=0):\n        """\n        \n\n        :param dx:\n        :param dy:\n        :return:\n        """\n        return dx\n')
        self.assertEqual(r["caret"], [4, 8])  # the summary line
        g = do(src, "generate_docstring", docstring_format="google")["text"]
        self.assertIn("        Args:\n            dx:\n            dy:\n\n        Returns:", g)
        self.assertNotIn("generate_docstring", ids('def f‸():\n    """Done."""\n'))

    def test_imports(self):
        src = "import os.pa‸th\n\nprint(os.path.join('a'), os.path.exists('b'))\n"
        self.assertEqual(do(src, "import_to_from")["text"], "from os.path import exists, join\n\nprint(join('a'), exists('b'))\n")
        self.assertNotIn("import_to_from", ids("import o‸s\n\nprint(os.sep, os)\n"))
        src = "from math import sq‸rt, pi as PI\n\nprint(sqrt(PI))\n"
        self.assertEqual(do(src, "from_to_import")["text"], "import math\n\nprint(math.sqrt(math.pi))\n")
        with tempfile.TemporaryDirectory() as d:
            sub = os.path.join(d, "pkg", "sub")
            os.makedirs(sub)
            for folder in (os.path.join(d, "pkg"), sub):
                open(os.path.join(folder, "__init__.py"), "w").close()
            path = os.path.join(sub, "mod.py")
            self.assertEqual(do("from ..ut‸il import helper\n", "relative_to_absolute", path=path)["text"], "from pkg.util import helper\n")
            self.assertEqual(do("from pkg.sub.ot‸her import x\n", "absolute_to_relative", path=path)["text"], "from .other import x\n")
            self.assertEqual(do("from pkg.ut‸il import x\n", "absolute_to_relative", path=path)["text"], "from ..util import x\n")

    @unittest.skipUnless(h.jedi, "jedi is not installed")
    def test_jedi_backed_annotation_and_argument_names(self):
        self.assertEqual(do("cou‸nt = len([1, 2])\n", "annotate_variable")["text"], "count: int = len([1, 2])\n")
        src = "def area(w, h, *, unit='m'):\n    return w * h\n\n\narea(2, ‸3, unit='cm')\n"
        self.assertEqual(do(src, "add_argument_names")["text"].splitlines()[-1], "area(w=2, h=3, unit='cm')")
        src = "def area(w, h, *, unit='m'):\n    return w * h\n\n\narea(unit='cm', h=‸3, w=2)\n"
        self.assertEqual(do(src, "remove_argument_names")["text"].splitlines()[-1], "area(2, 3, unit='cm')")

    def test_nothing_on_syntax_errors(self):
        self.assertEqual(ids("if x ‸== :\n"), [])


if __name__ == "__main__":
    unittest.main()
