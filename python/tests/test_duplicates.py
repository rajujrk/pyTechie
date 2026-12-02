"""Tests for Locate Duplicates (pytechie_duplicates.py)."""
import os
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
import pytechie_helper as h  # noqa: E402

A = '''"""Orders."""
import json


def order_total(order):
    total = 0
    for item in order["items"]:
        price = item["price"] * item["qty"]
        if item.get("discount"):
            price = price - price * item["discount"] / 100
        total = total + price
    return round(total, 2)
'''

# the same code with other names and literals
B = '''def invoice_sum(invoice):
    amount = 0
    for line in invoice["lines"]:
        cost = line["cost"] * line["count"]
        if line.get("rebate"):
            cost = cost - cost * line["rebate"] / 10
        amount = amount + cost
    return round(amount, 3)


class Cart:
    def ignored(self):
        return 1
'''

# the same shape, but calling other functions: not a copy
C = '''def other(order):
    total = 0
    for item in order["items"]:
        price = item["price"] * item["qty"]
        if item.fetch("discount"):
            price = price - price * item["discount"] / 100
        total = total + price
    return floor(total, 2)
'''


class DuplicatesTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.root = self.dir.name
        for name, text in {"a.py": A, "b.py": B, "c.py": C}.items():
            with open(os.path.join(self.root, name), "w", encoding="utf-8") as f:
                f.write(text)

    def tearDown(self):
        self.dir.cleanup()

    def find(self, **kw):
        return h.find_duplicates({"root": self.root, "minSize": 30, **kw})

    def test_renamed_copies_are_found_once_at_their_largest(self):
        r = self.find()
        self.assertEqual(r["files"], 3)
        self.assertEqual(len(r["groups"]), 1, r["groups"])
        copies = [(os.path.basename(c["path"]), c["start"], c["end"]) for c in r["groups"][0]["copies"]]
        self.assertEqual(copies, [("a.py", 6, 12), ("b.py", 2, 8)])

    def test_options(self):
        self.assertEqual(self.find(anonymizeNames=False)["groups"], [])
        self.assertEqual(self.find(anonymizeLiterals=False)["groups"], [])
        self.assertEqual(self.find(minSize=1000)["groups"], [])

    def test_unsaved_text_counts(self):
        path = os.path.join(self.root, "c.py")
        r = h.find_duplicates({"root": self.root, "minSize": 30, "sources": {path: A.replace('"""Orders."""', "")}})
        self.assertIn(path, [c["path"] for g in r["groups"] for c in g["copies"]])


if __name__ == "__main__":
    unittest.main()
