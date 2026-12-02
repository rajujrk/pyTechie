"""Tests for the class diagram and the FastAPI dependency graph (pytechie_diagram.py)."""
import os
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
import pytechie_helper as h  # noqa: E402

MODELS = '''from abc import ABC, abstractmethod
from dataclasses import dataclass
from enum import Enum

from django.db import models


class Color(Enum):
    RED = 1


class Shape(ABC):
    name: str = "shape"

    @abstractmethod
    def area(self) -> float: ...

    @staticmethod
    def unit() -> str:
        return "cm"


@dataclass
class Point:
    x: float
    y: float


class Circle(Shape):
    def __init__(self, center: Point, r: float):
        self.center = center
        self.r = r
        self._cache: dict[str, float] = {}

    def area(self) -> float:
        return 3.14 * self.r ** 2

    @property
    def diameter(self) -> float:
        return self.r * 2

    def __secret(self): ...


class Drawing:
    shapes: list[Shape]


class Article(models.Model): ...
'''

API = '''from typing import Annotated

from fastapi import APIRouter, Depends, FastAPI

app = FastAPI()
router = APIRouter()


def get_db(): ...


def get_user(db=Depends(get_db)): ...


class Pager:
    def __init__(self, db: Annotated[object, Depends(get_db)]): ...


def verify(): ...


@app.get("/items")
def items(user=Depends(get_user), pager: Pager = Depends()): ...


@router.post("/orders", dependencies=[Depends(verify)])
async def create(user: Annotated[dict, Depends(get_user)]): ...
'''


class DiagramTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.root = self.dir.name
        os.makedirs(os.path.join(self.root, "shapes"))
        for name, text in {"shapes/__init__.py": "", "shapes/models.py": MODELS, "api.py": API}.items():
            with open(os.path.join(self.root, name), "w", encoding="utf-8") as f:
                f.write(text)

    def tearDown(self):
        self.dir.cleanup()

    def test_class_diagram(self):
        d = h.diagram_classes({"root": self.root, "paths": [os.path.join(self.root, "shapes")]})
        lines = d["mermaid"].split("\n")
        for line in ["  class Color {", "    <<enumeration>>", "    <<abstract>>", "    +area()* float", "    +unit()$ str",
                     "    <<dataclass>>", "    +x: float", "    +center: Point", "    #_cache: dict~str, float~",
                     "    +diameter: float", "    -__secret()", "  Shape <|-- Circle", "  Circle --> Point : center",
                     '  Drawing --> "*" Shape : shapes', "  Model <|-- Article", "    <<library>>"]:
            self.assertIn(line, lines, line)
        circle = next(c for c in d["classes"] if c["name"] == "Circle")
        self.assertEqual((circle["module"], circle["line"]), ("shapes.models", MODELS.split("\n").index("class Circle(Shape):") + 1))

    def test_unsaved_text_is_used_and_no_classes_gives_none(self):
        path = os.path.join(self.root, "shapes", "models.py")
        d = h.diagram_classes({"root": self.root, "paths": [path], "sources": {path: "class Fresh:\n    pass\n"}})
        self.assertEqual([c["name"] for c in d["classes"]], ["Fresh"])
        self.assertIsNone(h.diagram_classes({"root": self.root, "paths": [os.path.join(self.root, "shapes", "__init__.py")]})["mermaid"])

    def test_fastapi_graph(self):
        g = h.diagram_fastapi({"root": self.root, "paths": [self.root]})
        self.assertEqual(g["endpoints"], 2)
        lines = g["mermaid"].split("\n")
        for line in ['  E0["GET /items"]', '  E1["POST /orders"]', "  E0 --> D_get_user", "  D_get_user --> D_get_db",
                     "  E0 --> D_Pager", "  D_Pager --> D_get_db", "  E1 --> D_get_user", "  E1 --> D_verify"]:
            self.assertIn(line, lines, line)
        self.assertEqual(lines.count('  D_get_db("get_db()")'), 1)
        nav = {n["id"]: n["line"] for n in g["nodes"]}
        self.assertEqual(nav["D_get_db"], API.split("\n").index("def get_db(): ...") + 1)
        self.assertIsNone(h.diagram_fastapi({"root": self.root, "paths": [os.path.join(self.root, "shapes")]})["mermaid"])


if __name__ == "__main__":
    unittest.main()
