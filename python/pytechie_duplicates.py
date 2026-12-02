"""Locate Duplicates: repeated code across files, found by comparing normalised syntax trees.

Runs of consecutive statements (at every nesting level) are compared after variable names and literals are made
anonymous (each optionally); calls keep the name of the function they call and attributes keep their names, so
`total = price * qty` matches `amount = cost * count` but `save(x)` does not match `delete(x)`. Imports and
docstrings are not compared. Only the largest copies are kept: a group whose copies all lie inside a bigger group
is dropped.
"""
import ast
import copy
import os

SKIP = {".git", ".venv", "venv", "env", "__pycache__", "node_modules", ".tox", "build", "dist", ".pytechie",
        ".mypy_cache", ".ruff_cache", ".pytest_cache", "site-packages", "migrations"}
MAX_WINDOW = 40  # statements in one compared run
MAX_GROUPS = 150


class _Anon(ast.NodeTransformer):
    """Variable names and literals made anonymous; called function names and attribute names kept."""

    def __init__(self, names, literals):
        self.names, self.literals = names, literals

    def visit_Name(self, n):
        return ast.Name(id="_", ctx=n.ctx) if self.names else n

    def visit_arg(self, n):
        self.generic_visit(n)
        if self.names:
            n.arg = "_"
        return n

    def visit_Constant(self, n):
        return ast.Constant(value=type(n.value).__name__) if self.literals else n

    def visit_Call(self, n):
        func = n.func if isinstance(n.func, ast.Name) else self.visit(n.func)
        n.args = [self.visit(a) for a in n.args]
        n.keywords = [self.visit(k) for k in n.keywords]
        n.func = func
        return n


def _files(paths):
    for p in paths:
        if os.path.isdir(p):
            for folder, dirs, files in os.walk(p):
                dirs[:] = sorted(d for d in dirs if d not in SKIP and not d.startswith("."))
                yield from (os.path.join(folder, f) for f in sorted(files) if f.endswith(".py"))
        elif p.endswith(".py") and os.path.isfile(p):
            yield p


def _compared(stmt):
    if isinstance(stmt, (ast.Import, ast.ImportFrom, ast.Pass)):
        return False
    return not (isinstance(stmt, ast.Expr) and isinstance(stmt.value, ast.Constant) and isinstance(stmt.value.value, str))


def _bodies(tree):
    """Every statement list in a tree: module, function and class bodies, branches, loops, handlers, cases."""
    for n in ast.walk(tree):
        for field in ("body", "orelse", "finalbody"):
            block = getattr(n, field, None)
            if isinstance(block, list) and block and isinstance(block[0], ast.stmt):
                yield block
        if isinstance(n, ast.Match):
            for c in n.cases:
                yield c.body


def _shape(stmt, anon):
    """The statement as compared: the hash of an anonymised dump of a copy (the tree keeps its names)."""
    return hash(ast.dump(anon.visit(copy.deepcopy(stmt)), annotate_fields=False))


def find(p):
    """{groups: [{size, lines, copies: [{path, start, end}]}], files, truncated}; the largest groups first."""
    root = p.get("root") or ""
    min_size = int(p.get("minSize") or 40)
    anon = _Anon(p.get("anonymizeNames", True), p.get("anonymizeLiterals", True))
    sources = p.get("sources") or {}
    seen = {}  # compared run -> [(path, start, end, size)]
    files = 0
    for path in _files(p.get("paths") or [root]):
        try:
            if path in sources:
                text = sources[path]
            else:
                with open(path, encoding="utf-8") as f:
                    text = f.read()
            tree = ast.parse(text)
        except (OSError, SyntaxError, UnicodeDecodeError, ValueError):
            continue
        files += 1
        for block in list(_bodies(tree)):
            stmts = [(s.lineno, s.end_lineno, _shape(s, anon), sum(1 for _ in ast.walk(s))) for s in block if _compared(s)]
            for i in range(len(stmts)):
                size = 0
                for j in range(i, min(len(stmts), i + MAX_WINDOW)):
                    size += stmts[j][3]
                    start, end = stmts[i][0], stmts[j][1]
                    if size >= min_size and end - start >= 2:
                        seen.setdefault(tuple(s[2] for s in stmts[i:j + 1]), []).append((path, start, end, size))
    groups = []
    for copies in seen.values():
        distinct = {(c[0], c[1]): c for c in copies}
        if len(distinct) >= 2:
            groups.append(sorted(distinct.values()))
    groups.sort(key=lambda g: (-g[0][3], -len(g)))
    kept, spans = [], {}
    for g in groups:
        if all(any(a <= c[1] and c[2] <= b for a, b in spans.get(c[0], [])) for c in g):
            continue  # part of a bigger duplicate
        kept.append(g)
        for c in g:
            spans.setdefault(c[0], []).append((c[1], c[2]))
    return {
        "groups": [{"size": g[0][3], "lines": g[0][2] - g[0][1] + 1,
                    "copies": [{"path": c[0], "start": c[1], "end": c[2]} for c in g]} for g in kept[:MAX_GROUPS]],
        "files": files,
        "truncated": len(kept) > MAX_GROUPS,
    }
