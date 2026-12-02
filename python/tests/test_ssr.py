"""Tests for Structural Search & Replace (pytechie_ssr.py)."""
import os
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
import pytechie_helper as h  # noqa: E402
from pytechie_refactor import RefactorError  # noqa: E402

CODE = '''import logging

log = logging.getLogger(__name__)


def total(items):
    if len(items) == 0:
        return 0
    print("total", len(items), sep=": ")
    x = items[0] + items[0]
    y = items[0] + items[1]
    return sum(items)


def get_user(db):
    return db.query("user")


def save(db):
    db.commit()
    db.close()
'''


class SsrTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.path = os.path.join(self.dir.name, "app.py")
        with open(self.path, "w", encoding="utf-8") as f:
            f.write(CODE)

    def tearDown(self):
        self.dir.cleanup()

    def search(self, pattern, **kw):
        return h.ssr_search({"root": self.dir.name, "pattern": pattern, **kw})["matches"]

    def texts(self, pattern, **kw):
        return [m["text"] for m in self.search(pattern, **kw)]

    def test_expressions_and_variables(self):
        self.assertEqual(self.texts("len($x$) == 0"), ["len(items) == 0"])
        m = self.search("len($x$) == 0")[0]
        self.assertEqual((m["line"], m["column"], m["endColumn"], m["bindings"]), (7, 7, 22, {"x": "items"}))
        # the same variable twice: the same code
        self.assertEqual(self.texts("$a$ + $a$"), ["items[0] + items[0]"])
        self.assertEqual(len(self.search("$a$ + $b$")), 2)

    def test_many_names_and_filters(self):
        self.assertEqual(self.texts("print($args*$)"), ['print("total", len(items), sep=": ")'])
        self.assertEqual(self.texts("print($a$)"), [])  # a single argument does not match three
        self.assertEqual(self.texts("$obj$.$method$($args*$)", filters={"method": "^(commit|close)$"}), ["db.commit()", "db.close()"])
        self.assertEqual([m["line"] for m in self.search("def $f$($p$):\n    return $p$.query($q$)")], [15])
        self.assertEqual([m["line"] for m in self.search("def $f$($p$): $body*$", filters={"f": "^get_"})], [15])

    def test_statement_sequences(self):
        m = self.search("$db$.commit()\n$db$.close()")
        self.assertEqual([(x["line"], x["endLine"]) for x in m], [(20, 21)])

    def test_replace(self):
        r = h.ssr_replace({"root": self.dir.name, "pattern": "len($x$) == 0", "replacement": "not $x$"})
        self.assertEqual(r["count"], 1)
        self.assertIn("    if not items:\n", r["changes"][self.path])
        r = h.ssr_replace({"root": self.dir.name, "pattern": "$db$.commit()\n$db$.close()", "replacement": "with $db$:\n    $db$.commit()"})
        self.assertIn("def save(db):\n    with db:\n        db.commit()\n", r["changes"][self.path])

    def test_errors(self):
        with self.assertRaises(RefactorError):
            self.search("len($x$")
        with self.assertRaises(RefactorError):
            self.search("$x$", filters={"x": "("})


if __name__ == "__main__":
    unittest.main()
