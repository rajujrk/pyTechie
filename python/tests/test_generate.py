"""Tests for Generate (pytechie_generate.py) through the helper methods; needs jedi (tools venv)."""
import os
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
import pytechie_helper as h  # noqa: E402

BASE = '''from abc import ABC, abstractmethod
from typing import Optional


class Base(ABC):
    @abstractmethod
    def area(self) -> float:
        ...

    def describe(self, prefix: str = "shape", *, upper: bool = False) -> str:
        return prefix

    async def fetch(self, url: Optional[str] = None, *args, **kw) -> None:
        pass

    @property
    def label(self) -> str:
        return "b"
'''

BOX = '''from base import Base


class Box(Base):
    side: float = 1.0
    name: str


class Plain(Base):
    pass


class Point:
    def __init__(self, x, y):
        self.x = x
        self.y = y
'''


@unittest.skipUnless(h.jedi, "jedi is not installed")
class GenerateTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.root = os.path.realpath(self.dir.name)
        for name, text in (("base.py", BASE), ("box.py", BOX)):
            with open(os.path.join(self.root, name), "w", encoding="utf-8") as f:
                f.write(text)

    def tearDown(self):
        self.dir.cleanup()

    def p(self, line, **kw):
        return {"source": BOX, "path": os.path.join(self.root, "box.py"), "root": self.root, "line": line, "column": 4, **kw}

    def test_info_lists_inherited_abstract_and_dunders(self):
        i = h.generate_info(self.p(5))
        self.assertEqual(i["className"], "Box")
        self.assertEqual({m["name"] for m in i["override"]}, {"area", "describe", "fetch", "label"})
        self.assertEqual([m["name"] for m in i["implement"]], ["area"])
        self.assertEqual(i["dunders"], ["__init__", "__repr__", "__eq__", "__hash__"])
        self.assertEqual(h.generate_info(self.p(1)), {"className": None})

    def test_override_copies_signatures_and_forwards_to_super(self):
        out = h.generate_code(self.p(5, mode="override", names=["describe", "fetch", "label"]))["text"]
        self.assertIn('    def describe(self, prefix: str = "shape", *, upper: bool = False) -> str:\n'
                      '        return super().describe(prefix, upper=upper)\n', out)
        # Optional is not imported in box.py: that annotation is left out
        self.assertIn("    async def fetch(self, url=None, *args, **kw) -> None:\n        await super().fetch(url, *args, **kw)\n", out)
        self.assertIn("    @property\n    def label(self) -> str:\n        return super().label\n", out)

    def test_implement_replaces_a_pass_body(self):
        r = h.generate_code(self.p(10, mode="implement", names=["area"]))
        self.assertIn("class Plain(Base):\n    def area(self) -> float:\n        pass\n\n\nclass Point", r["text"])
        self.assertEqual(r["caret"], [11, 8])

    def test_dunders_from_annotated_fields_and_from_init(self):
        out = h.generate_code(self.p(5, mode="dunder", names=["__init__", "__repr__", "__eq__", "__hash__"]))["text"]
        self.assertIn("    def __init__(self, name: str, side: float = 1.0):\n        self.side = side\n        self.name = name\n", out)
        self.assertIn('        return f"{type(self).__name__}(side={self.side!r}, name={self.name!r})"\n', out)
        self.assertIn("        return (self.side, self.name) == (other.side, other.name)\n", out)
        self.assertIn("        return hash((self.side, self.name))", out)
        i = h.generate_info(self.p(14))
        self.assertEqual(i["dunders"], ["__repr__", "__eq__", "__hash__"])  # __init__ exists already
        self.assertIn("return hash((self.x, self.y))", h.generate_code(self.p(14, mode="dunder", names=["__hash__"]))["text"])


if __name__ == "__main__":
    unittest.main()
