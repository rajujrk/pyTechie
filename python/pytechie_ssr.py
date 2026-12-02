"""Structural Search & Replace for Python: a code pattern with $variables$, matched on syntax trees.

A pattern is an expression or one or more statements. `$x$` matches any expression or name; the same variable
used twice must match the same code. `$x*$` matches any number of list elements (call arguments, statements in
a body, …). Filters restrict a variable's matched text with a regular expression. A replacement is code in which
`$x$` stands for the text the variable matched.
"""
import ast
import os
import re

from pytechie_refactor import RefactorError

SKIP = {".git", ".venv", "venv", "env", "__pycache__", "node_modules", ".tox", "build", "dist", ".pytechie",
        ".mypy_cache", ".ruff_cache", ".pytest_cache", "site-packages"}
VAR = re.compile(r"\$([A-Za-z_]\w*)(\*?)\$")
IGNORED = {"ctx", "type_comment", "kind", "lineno", "col_offset", "end_lineno", "end_col_offset", "type_ignores"}


PatternError = RefactorError  # shown to the user as the reason


def _ident(name, many):
    return f"__ssr_{name}{'_many' if many else ''}__"


def _var(text):
    """(name, many) when `text` is a variable's placeholder identifier."""
    m = re.fullmatch(r"__ssr_(\w+?)(_many)?__", text) if isinstance(text, str) else None
    return (m.group(1), bool(m.group(2))) if m else None


def _compile(pattern):
    """The pattern as ('expr', node) or ('stmts', [nodes])."""
    code = VAR.sub(lambda m: _ident(m.group(1), m.group(2) == "*"), pattern.strip())
    if not code:
        raise PatternError("The pattern is empty")
    try:
        return "expr", ast.parse(code, mode="eval").body
    except SyntaxError:
        pass
    try:
        body = ast.parse(code).body
    except SyntaxError as e:
        raise PatternError(f"The pattern is not Python: {e.msg} (line {e.lineno})") from None
    if len(body) == 1 and isinstance(body[0], ast.Expr):
        return "expr", body[0].value
    return "stmts", body


class _Matcher:
    def __init__(self, src, filters):
        self.src, self.filters = src, filters

    def text(self, node):
        if isinstance(node, list):
            if not node:
                return ""
            first, last = node[0], node[-1]
            return self._span(first.lineno, first.col_offset, last.end_lineno, last.end_col_offset)
        if isinstance(node, str):
            return node
        return ast.get_source_segment(self.src, node) or ast.unparse(node)

    def _span(self, l1, c1, l2, c2):
        lines = self.src.splitlines(keepends=True)
        if l1 == l2:
            return lines[l1 - 1].encode()[c1:c2].decode(errors="replace")
        return lines[l1 - 1].encode()[c1:].decode(errors="replace") + "".join(lines[l1:l2 - 1]) + lines[l2 - 1].encode()[:c2].decode(errors="replace")

    def bind(self, name, value, env):
        """A variable takes `value`: the same code each time it appears, and its filter must accept it."""
        # a name compares by the name: `def f($p$)` binds the string "db", `$p$.query` the Name db
        shape = ("name", value.id) if isinstance(value, ast.Name) else ("name", value) if isinstance(value, str) else \
            ast.dump(value) if isinstance(value, ast.AST) else [ast.dump(v) for v in value]
        if name in env:
            return env[name][0] == shape
        f = self.filters.get(name)
        if f and not re.search(f, self.text(value)):
            return False
        env[name] = (shape, value)
        return True

    def match(self, p, t, env):
        if isinstance(p, ast.Expr) and isinstance(p.value, ast.Name) and _var(p.value.id) and isinstance(t, ast.stmt):
            return self.bind(_var(p.value.id)[0], t, env)  # $x$ alone on a line: any statement
        if isinstance(p, ast.Name) and _var(p.id):
            return isinstance(t, ast.expr) and self.bind(_var(p.id)[0], t, env)
        if isinstance(p, str) and _var(p):
            return isinstance(t, str) and self.bind(_var(p)[0], t, env)  # a name position: def $f$, obj.$attr$
        if isinstance(p, ast.arg) and _var(p.arg):
            return isinstance(t, ast.arg) and self.bind(_var(p.arg)[0], t.arg, env)
        if type(p) is not type(t):
            return False
        if isinstance(p, ast.Call) and not p.keywords and p.args and self.many(p.args[-1]):
            # f($args*$) also takes the keyword arguments: they follow the positional ones, so the text bound
            # to $args$ is the whole argument list
            trial = dict(env)
            if self.match(p.func, t.func, trial) and self.match_list(p.args, t.args + t.keywords, trial):
                env.clear()
                env.update(trial)
                return True
            return False
        if isinstance(p, list):
            return self.match_list(p, t, env)
        if not isinstance(p, ast.AST):
            return p == t
        if isinstance(p, ast.Constant):
            return type(p.value) is type(t.value) and p.value == t.value
        for field in p._fields:
            if field in IGNORED:
                continue
            if not self.match(getattr(p, field, None), getattr(t, field, None), env):
                return False
        return True

    def many(self, node):
        name = node.value.id if isinstance(node, ast.Expr) and isinstance(node.value, ast.Name) else node.id if isinstance(node, ast.Name) else None
        v = _var(name)
        return v[0] if v and v[1] else None

    def match_list(self, ps, ts, env):
        if not ps:
            return not ts
        name = self.many(ps[0])
        if name is not None:  # $x*$: any number of elements, the shortest run that lets the rest match
            for k in range(len(ts) + 1):
                trial = dict(env)
                if self.bind(name, ts[:k], trial) and self.match_list(ps[1:], ts[k:], trial):
                    env.clear()
                    env.update(trial)
                    return True
            return False
        if not ts:
            return False
        trial = dict(env)
        if self.match(ps[0], ts[0], trial) and self.match_list(ps[1:], ts[1:], trial):
            env.clear()
            env.update(trial)
            return True
        return False


def _files(paths):
    for p in paths:
        if os.path.isdir(p):
            for folder, dirs, files in os.walk(p):
                dirs[:] = sorted(d for d in dirs if d not in SKIP and not d.startswith("."))
                yield from (os.path.join(folder, f) for f in sorted(files) if f.endswith(".py"))
        elif p.endswith(".py") and os.path.isfile(p):
            yield p


def _blocks(tree):
    for n in ast.walk(tree):
        for field in ("body", "orelse", "finalbody"):
            block = getattr(n, field, None)
            if isinstance(block, list) and block and isinstance(block[0], ast.stmt):
                yield block


def _matches_in(src, tree, kind, pattern, filters):
    m = _Matcher(src, filters)
    found = []
    if kind == "expr":
        for node in ast.walk(tree):
            env = {}
            if isinstance(node, ast.expr) and m.match(pattern, node, env):
                found.append((node.lineno, node.col_offset, node.end_lineno, node.end_col_offset, env))
    else:
        for block in _blocks(tree):
            for i in range(len(block)):
                for j in range(i + 1, len(block) + 1):
                    env = {}
                    if m.match_list(pattern, block[i:j], env):
                        found.append((block[i].lineno, block[i].col_offset, block[j - 1].end_lineno, block[j - 1].end_col_offset, env))
                        break
    # an outer match wins over the matches inside it
    found.sort(key=lambda f: (f[0], f[1], -f[2], -f[3]))
    kept = []
    for f in found:
        if kept and (f[0], f[1]) >= (kept[-1][0], kept[-1][1]) and (f[2], f[3]) <= (kept[-1][2], kept[-1][3]):
            continue
        kept.append(f)
    return m, kept


def _load(p):
    sources = p.get("sources") or {}
    for path in _files(p.get("paths") or [p.get("root") or "."]):
        try:
            if path in sources:
                text = sources[path]
            else:
                with open(path, encoding="utf-8") as f:
                    text = f.read()
            yield path, text, ast.parse(text)
        except (OSError, SyntaxError, UnicodeDecodeError, ValueError):
            continue


def _filters(p):
    filters = {k: v for k, v in (p.get("filters") or {}).items() if v}
    for name, f in filters.items():
        try:
            re.compile(f)
        except re.error as e:
            raise PatternError(f"The filter of ${name}$ is not a regular expression: {e}") from None
    return filters


def _char_col(src, line, col_bytes):
    return len(src.splitlines(keepends=True)[line - 1].encode()[:col_bytes].decode(errors="replace"))


def search(p):
    """{matches: [{path, line, column, endLine, endColumn, text, bindings}], files} (columns 0-based characters)."""
    kind, pattern = _compile(p["pattern"])
    filters = _filters(p)
    out, files = [], 0
    for path, src, tree in _load(p):
        files += 1
        m, found = _matches_in(src, tree, kind, pattern, filters)
        for l1, c1, l2, c2, env in found:
            text = m._span(l1, c1, l2, c2)
            out.append({"path": path, "line": l1, "column": _char_col(src, l1, c1), "endLine": l2, "endColumn": _char_col(src, l2, c2),
                        "text": text.split("\n")[0], "lineText": src.splitlines()[l1 - 1],
                        "bindings": {k: m.text(v[1]) for k, v in env.items()}})
            if len(out) >= 2000:
                return {"matches": out, "files": files, "truncated": True}
    return {"matches": out, "files": files, "truncated": False}


def replace(p):
    """{changes: {path: new text}, count}: every match replaced by the replacement with its variables filled in."""
    kind, pattern = _compile(p["pattern"])
    filters = _filters(p)
    template = p.get("replacement") or ""
    changes, count = {}, 0
    for path, src, tree in _load(p):
        m, found = _matches_in(src, tree, kind, pattern, filters)
        if not found:
            continue
        lines = src.splitlines(keepends=True)
        starts = [0]
        for line in lines:
            starts.append(starts[-1] + len(line.encode()))
        data = src.encode()
        for l1, c1, l2, c2, env in sorted(found, key=lambda f: (f[0], f[1]), reverse=True):
            indent = re.match(r"\s*", lines[l1 - 1]).group()

            def fill(v, env=env):
                return m.text(env[v.group(1)][1]) if v.group(1) in env else v.group(0)

            new = VAR.sub(fill, template)
            new = new.replace("\n", "\n" + indent) if kind == "stmts" else new  # later lines keep the block's indent
            data = data[:starts[l1 - 1] + c1] + new.encode() + data[starts[l2 - 1] + c2:]
            count += 1
        changes[path] = data.decode()
    return {"changes": changes, "count": count}
