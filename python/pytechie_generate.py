"""Generate (Cmd+N) for the class at the caret: Override / Implement Methods and dunder methods.

Inherited members come from the helper's `inherited()` (jedi follows the bases); each method's
signature is read from its own source (.py or a .pyi stub) with `ast`, so parameters, defaults and
annotations are copied as written. Annotations that name something this module cannot see are
left out, and a stub's `...` defaults are never forwarded as values.
"""
import ast
import builtins
import os

from pytechie_refactor import RefactorError, _params, _render, _Src

FUNCS = (ast.FunctionDef, ast.AsyncFunctionDef)
DUNDERS = ("__init__", "__repr__", "__eq__", "__hash__")
_modules = {}


def _module(path):
    try:
        mtime = os.path.getmtime(path)
    except OSError:
        return None
    hit = _modules.get(path)
    if hit and hit[0] == mtime:
        return hit[1]
    try:
        with open(path, encoding="utf-8") as f:
            src = _Src(f.read())
    except (OSError, SyntaxError, UnicodeDecodeError, ValueError):
        return None
    _modules[path] = (mtime, src)
    return src


def _class_at(src, line):
    best = None
    for n in ast.walk(src.tree):
        if isinstance(n, ast.ClassDef) and n.lineno <= line <= n.end_lineno and (best is None or n.lineno >= best.lineno):
            best = n
    return best


def _decorators(fn):
    out = set()
    for d in fn.decorator_list:
        d = d.func if isinstance(d, ast.Call) else d
        if isinstance(d, ast.Name):
            out.add(d.id)
        elif isinstance(d, ast.Attribute):
            out.add(d.attr)
    return out


def _is_abstract(fn):
    if "abstractmethod" in _decorators(fn):
        return True
    body = [s for s in fn.body if not (isinstance(s, ast.Expr) and isinstance(s.value, ast.Constant) and isinstance(s.value.value, str))]
    return len(body) == 1 and isinstance(body[0], ast.Raise) and body[0].exc is not None and "NotImplementedError" in ast.unparse(body[0].exc)


def _visible_names(tree):
    """Names a module can use at run time: builtins plus what it imports, defines or assigns at module level."""
    out = set(dir(builtins))
    for n in tree.body:
        if isinstance(n, (ast.Import, ast.ImportFrom)):
            out.update((a.asname or a.name).split(".")[0] for a in n.names)
        elif isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
            out.add(n.name)
        elif isinstance(n, (ast.Assign, ast.AnnAssign)):
            for t in (n.targets if isinstance(n, ast.Assign) else [n.target]):
                out.update(x.id for x in ast.walk(t) if isinstance(x, ast.Name))
    return out


def _resolvable(text, names):
    try:
        tree = ast.parse(text, mode="eval")
    except SyntaxError:
        return False
    return all(n.id in names for n in ast.walk(tree) if isinstance(n, ast.Name))


def _describe(member, names, current=(None, None)):
    """An inherited method's signature, read from its source; None when it cannot be read."""
    path, line = member.get("path"), member.get("line")
    if path and current[0] and os.path.abspath(path) == os.path.abspath(current[0]):
        src = current[1]  # a base in the file being edited: its unsaved text
    else:
        src = _module(path) if path and path.endswith((".py", ".pyi")) else None
    if src is None:
        return None
    fn = next((n for n in ast.walk(src.tree) if isinstance(n, FUNCS) and n.name == member["name"] and n.lineno == line), None)
    if fn is None:
        return None
    decos = _decorators(fn)
    if {"setter", "deleter", "overload"} & decos:
        return None
    kind = "property" if "property" in decos else "staticmethod" if "staticmethod" in decos else "classmethod" if "classmethod" in decos else "method"
    params = _params(src, fn)
    first, rest = (None, params) if kind == "staticmethod" or not params else (params[0], params[1:])
    for q in rest:
        if q["annotation"] and not _resolvable(q["annotation"], names):
            q["annotation"] = None
    ret = src.source(fn.returns)
    if ret and not _resolvable(ret, names):
        ret = None
    return {
        "name": fn.name, "from": member.get("from"), "kind": kind, "first": first["name"] if first else None,
        "params": rest, "returns": ret, "async": isinstance(fn, ast.AsyncFunctionDef), "abstract": _is_abstract(fn),
        "stub": path.endswith(".pyi"), "signature": f"({_render(rest)})" + (f" -> {ret}" if ret else "")
    }


def _fields(src, cls):
    """Annotated class-level fields; otherwise the attributes __init__ assigns on self."""
    out = []
    for s in cls.body:
        if isinstance(s, ast.AnnAssign) and isinstance(s.target, ast.Name) and "ClassVar" not in src.source(s.annotation):
            out.append({"name": s.target.id, "annotation": src.source(s.annotation), "default": src.source(s.value)})
    if out:
        return out, True
    init = next((s for s in cls.body if isinstance(s, FUNCS) and s.name == "__init__"), None)
    attrs = sorted((n for n in ast.walk(init) if isinstance(n, ast.Attribute) and isinstance(n.ctx, ast.Store)
                    and isinstance(n.value, ast.Name) and n.value.id == "self"), key=lambda n: (n.lineno, n.col_offset)) if init else []
    seen = []
    for a in attrs:
        if a.attr not in seen and not a.attr.startswith("__"):
            seen.append(a.attr)
    return [{"name": a, "annotation": None, "default": None} for a in seen], False


def _context(p, inherited):
    src = _Src(p.get("source", ""))
    cls = _class_at(src, p["line"])
    if cls is None:
        return None
    names = _visible_names(src.tree)
    methods = []
    for m in inherited.get(f"{cls.name}@{cls.lineno}", []):
        if m["kind"] not in ("method", "property") or (m["name"].startswith("__") and not m["name"].endswith("__")):
            continue
        d = _describe(m, names, (p.get("path"), src))
        if d:
            methods.append(d)
    fields, annotated = _fields(src, cls)
    defined = {s.name for s in cls.body if isinstance(s, FUNCS)}
    dataclass = "dataclass" in _decorators(cls)
    dunders = [k for k in DUNDERS if k not in defined and fields and not dataclass and (k != "__init__" or annotated)]
    return src, cls, methods, fields, dunders


def info(p, inherited):
    ctx = _context(p, inherited)
    if ctx is None:
        return {"className": None}
    _, cls, methods, fields, dunders = ctx
    strip = lambda m: {k: v for k, v in m.items() if k in ("name", "from", "kind", "signature", "abstract")}  # noqa: E731
    return {"className": cls.name, "override": [strip(m) for m in methods],
            "implement": [strip(m) for m in methods if m["abstract"]], "dunders": dunders, "fields": [f["name"] for f in fields]}


def _stub(m, ind, unit, implement):
    first = [{"name": m["first"], "kind": "posonly" if any(q["kind"] == "posonly" for q in m["params"]) else "normal", "default": None, "annotation": None}] if m["first"] else []
    params = [dict(q) for q in m["params"]]
    forward_all = not implement and m["stub"] and any(q["default"] == "..." for q in params)
    if forward_all:  # a stub's `...` defaults are not the real ones: pass everything through as given
        params = [{"name": "args", "kind": "varargs", "default": None, "annotation": None}, {"name": "kwargs", "kind": "varkw", "default": None, "annotation": None}]
    elif implement:
        for q in params:
            if q["default"] == "...":
                q["default"] = "None"
    decos = {"property": ["@property"], "staticmethod": ["@staticmethod"], "classmethod": ["@classmethod"]}.get(m["kind"], [])
    head = f"{'async ' if m['async'] else ''}def {m['name']}({_render(first + params)})" + (f" -> {m['returns']}" if m["returns"] else "") + ":"
    if implement or m["abstract"]:
        body = "pass"
    elif m["kind"] == "property":
        body = f"return super().{m['name']}"
    else:
        args = []
        for q in params:
            args.append({"varargs": f"*{q['name']}", "varkw": f"**{q['name']}", "kwonly": f"{q['name']}={q['name']}"}.get(q["kind"], q["name"]))
        target = f"{m['from']}.{m['name']}" if m["kind"] == "staticmethod" else f"super().{m['name']}"
        call = f"{'await ' if m['async'] else ''}{target}({', '.join(args)})"
        body = call if m["returns"] == "None" else f"return {call}"
    return [ind + d for d in decos] + [ind + head, ind + unit + body]


def _dunder(kind, cls_name, fields, ind, u):
    names = [f["name"] for f in fields]
    if kind == "__init__":
        ordered = [f for f in fields if not f["default"]] + [f for f in fields if f["default"]]
        params = ", ".join(f["name"] + (f": {f['annotation']}" if f["annotation"] else "") + ((" = " if f["annotation"] else "=") + f["default"] if f["default"] else "") for f in ordered)
        return [f"{ind}def __init__(self, {params}):"] + [f"{ind}{u}self.{n} = {n}" for n in names]
    if kind == "__repr__":
        inner = ", ".join(f"{n}={{self.{n}!r}}" for n in names)
        return [f"{ind}def __repr__(self):", f'{ind}{u}return f"{{type(self).__name__}}({inner})"']
    if kind == "__eq__":
        cmp = f"self.{names[0]} == other.{names[0]}" if len(names) == 1 else "(" + ", ".join(f"self.{n}" for n in names) + ") == (" + ", ".join(f"other.{n}" for n in names) + ")"
        return [f"{ind}def __eq__(self, other):", f"{ind}{u}if not isinstance(other, {cls_name}):", f"{ind}{u}{u}return NotImplemented", f"{ind}{u}return {cmp}"]
    tup = "(" + ", ".join(f"self.{n}" for n in names) + ("," if len(names) == 1 else "") + ")"
    return [f"{ind}def __hash__(self):", f"{ind}{u}return hash({tup})"]


def generate(p, inherited):
    """Adds the chosen members to the class at the caret: {"text", "caret": [line, column]}."""
    ctx = _context(p, inherited)
    if ctx is None:
        raise RefactorError("Put the caret inside a class")
    src, cls, methods, fields, dunders = ctx
    if cls.body[0].lineno == cls.lineno:
        raise RefactorError(f"Put the body of {cls.name} on its own lines first")
    first_line = src.lines[cls.body[0].lineno - 1]
    ind = first_line[: len(first_line) - len(first_line.lstrip())]
    class_line = src.lines[cls.lineno - 1]
    unit = ind[len(class_line) - len(class_line.lstrip()):] or "    "
    mode, names = p.get("mode"), p.get("names") or []
    blocks = []
    if mode in ("override", "implement"):
        by_name = {m["name"]: m for m in methods}
        blocks = [_stub(by_name[n], ind, unit, mode == "implement") for n in names if n in by_name]
    elif mode == "dunder":
        blocks = [_dunder(n, cls.name, fields, ind, unit) for n in names if n in dunders]
    if not blocks:
        raise RefactorError("Nothing to generate")
    only = cls.body[0]
    placeholder = len(cls.body) == 1 and (isinstance(only, ast.Pass) or (isinstance(only, ast.Expr) and isinstance(only.value, ast.Constant) and only.value.value is Ellipsis))
    lines = []
    for b in blocks:
        lines += ([""] if lines else []) + b
    if placeholder:  # a class that only says `pass` / `...` gets the members instead
        at, end, start_line = only.lineno, only.end_lineno, only.lineno
        new = src.text[: src.starts[at - 1]] + "\n".join(lines) + src.text[min(src.starts[end] - 1, len(src.text)):]
    else:
        end = cls.end_lineno
        start_line = end + 2
        cut = min(src.starts[end] - 1, len(src.text))
        new = src.text[:cut] + "\n\n" + "\n".join(lines) + src.text[cut:]
    body_line = start_line + next(i for i, ln in enumerate(blocks[0]) if ln.lstrip().startswith(("def ", "async def "))) + 1
    return {"text": new, "caret": [body_line, len(ind) + len(unit)]}
