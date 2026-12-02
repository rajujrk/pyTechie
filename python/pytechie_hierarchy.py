"""Call and type hierarchies for the Hierarchy tool window.

Callers come from jedi's project-wide references of a function, grouped by the function (or module)
that contains each call; callees from the calls inside a function, resolved with jedi. Supertypes
follow each class's bases with jedi; subtypes are found by scanning the project's modules for
classes whose bases name the class and checking each candidate with jedi.
"""
import ast
import os

from pytechie_generate import _module
from pytechie_refactor import RefactorError, _def_tokens, _read, _Src

try:
    import jedi
except ImportError:
    jedi = None

FUNCS = (ast.FunctionDef, ast.AsyncFunctionDef)
SKIP_DIRS = {".git", ".venv", "venv", "env", "node_modules", "__pycache__", ".pytechie", ".mypy_cache", ".ruff_cache", ".pytest_cache", "build", "dist", "site-packages"}
MAX_FILES = 4000
MAX_DEPTH = 8


def _source(path, p):
    if path and os.path.abspath(path) == os.path.abspath(p.get("path") or "") and p.get("source") is not None:
        return _Src(p["source"])
    return _module(path) if path else None


def _parents(tree):
    par = {}
    for n in ast.walk(tree):
        for c in ast.iter_child_nodes(n):
            par[c] = n
    return par


def _qualified(node, par):
    names = [node.name]
    up = par.get(node)
    while up is not None:
        if isinstance(up, (ast.ClassDef, ast.FunctionDef, ast.AsyncFunctionDef)):
            names.append(up.name)
        up = par.get(up)
    return ".".join(reversed(names))


def _name_pos(src, node):
    """(line, character column) where a def's or class's name starts."""
    if isinstance(node, FUNCS):
        return src.line_col(_def_tokens(src, node)[0])
    line = src.lines[node.lineno - 1]
    col = line.index(node.name, line.index("class") + 5)
    return node.lineno, col


def _ref_pos(src, node):
    """(line, character column) of the last name in a Name / Attribute expression."""
    if isinstance(node, ast.Attribute):
        return src.line_col(src.off(node.end_lineno, node.end_col_offset) - len(node.attr))
    return src.line_col(src.off(node.lineno, node.col_offset))


def _node(src, n, par, path):
    line, col = _name_pos(src, n)
    kind = "class" if isinstance(n, ast.ClassDef) else "method" if isinstance(par.get(n), ast.ClassDef) else "function"
    return {"name": _qualified(n, par), "path": path, "line": line, "column": col, "kind": kind}


# ---------------------------------------------------------------------------------- calls

def _function(script, p):
    """(path, _Src, FunctionDef) for p["target"] or the function at the caret."""
    t = p.get("target")
    if t:
        src = _source(t["path"], p)
        fn = next((n for n in ast.walk(src.tree) if isinstance(n, FUNCS) and n.lineno == t["line"]), None) if src else None
        if fn is None:
            raise RefactorError(f"{t.get('name', 'The function')} is no longer at line {t['line']}")
        return t["path"], src, fn
    target = None
    try:
        for d in script.goto(p["line"], p["column"], follow_imports=True):
            if d.type == "function" and d.module_path and str(d.module_path).endswith(".py"):
                target = d
                break
    except Exception:
        pass
    if target is not None:
        path = str(target.module_path)
        src = _Src(_read(path, p))
        fn = next((n for n in ast.walk(src.tree) if isinstance(n, FUNCS) and n.name == target.name and n.lineno == target.line), None)
        if fn is not None:
            return path, src, fn
    src = _Src(p.get("source", ""))
    best = None
    for n in ast.walk(src.tree):
        if isinstance(n, FUNCS) and n.lineno <= p["line"] <= n.end_lineno and (best is None or n.lineno >= best.lineno):
            best = n
    if best is None:
        raise RefactorError("Put the caret on a function, on a call of it, or inside its body")
    return p.get("path"), src, best


def _enclosing(src, line, par):
    best = None
    for n in ast.walk(src.tree):
        if isinstance(n, FUNCS) and n.lineno <= line <= n.end_lineno and (best is None or n.lineno >= best.lineno):
            best = n
    return best


def callers(script, project, p):
    path, src, fn = _function(script, p)
    par = _parents(src.tree)
    root = _node(src, fn, par, path)
    s = jedi.Script(src.text, path=path, project=project) if path else script
    groups = {}
    for r in s.get_references(root["line"], root["column"], scope="project" if path else "file"):
        if r.is_definition():
            continue
        rpath = str(r.module_path) if r.module_path else path
        rsrc = src if rpath == path else _source(rpath, p)
        if rsrc is None:
            continue
        after = rsrc.char_off(r.line, r.column) + len(fn.name)
        if not rsrc.text[after:after + 40].lstrip().startswith("("):
            continue  # a reference, not a call
        rpar = par if rsrc is src else _parents(rsrc.tree)
        enc = _enclosing(rsrc, r.line, rpar)
        if enc is not None:
            item = _node(rsrc, enc, rpar, rpath)
        else:
            item = {"name": os.path.splitext(os.path.basename(rpath or "module"))[0], "path": rpath, "line": r.line, "column": r.column, "kind": "module"}
        key = (rpath, item["line"], item["kind"])
        g = groups.setdefault(key, {**item, "calls": []})
        g["calls"].append(r.line)
    return {"root": root, "items": sorted(groups.values(), key=lambda g: (g["path"] or "", g["line"]))}


def callees(script, project, p):
    path, src, fn = _function(script, p)
    par = _parents(src.tree)
    root = _node(src, fn, par, path)
    s = jedi.Script(src.text, path=path, project=project) if path else script
    seen = {}
    calls = sorted((n for n in ast.walk(fn) if isinstance(n, ast.Call) and isinstance(n.func, (ast.Name, ast.Attribute))), key=lambda n: (n.lineno, n.col_offset))
    for c in calls:
        line, col = _ref_pos(src, c.func)
        try:
            defs = s.goto(line, col, follow_imports=True)
        except Exception:
            defs = []
        d = defs[0] if defs else None
        name = c.func.attr if isinstance(c.func, ast.Attribute) else c.func.id
        if d is None:
            key = ("?", name)
            item = {"name": name, "path": None, "line": 0, "column": 0, "kind": "unresolved"}
        else:
            dpath = str(d.module_path) if d.module_path else None
            key = (dpath, d.line, d.name)
            project_code = bool(dpath and dpath.endswith(".py") and d.module_name not in ("builtins",) and "site-packages" not in dpath)
            item = {"name": d.full_name or d.name, "path": dpath, "line": d.line or 0, "column": d.column or 0,
                    "kind": d.type if project_code else "library"}
        g = seen.setdefault(key, {**item, "calls": []})
        g["calls"].append(c.lineno)
    return {"root": root, "items": list(seen.values())}


# ---------------------------------------------------------------------------------- types

def _class(script, p):
    t = p.get("target")
    if t:
        src = _source(t["path"], p)
        cls = next((n for n in ast.walk(src.tree) if isinstance(n, ast.ClassDef) and n.lineno == t["line"]), None) if src else None
        if cls is None:
            raise RefactorError(f"{t.get('name', 'The class')} is no longer at line {t['line']}")
        return t["path"], src, cls
    try:
        for d in script.goto(p["line"], p["column"], follow_imports=True):
            if d.type == "class" and d.module_path and str(d.module_path).endswith(".py"):
                path = str(d.module_path)
                src = _Src(_read(path, p))
                cls = next((n for n in ast.walk(src.tree) if isinstance(n, ast.ClassDef) and n.name == d.name and n.lineno == d.line), None)
                if cls is not None:
                    return path, src, cls
    except Exception:
        pass
    src = _Src(p.get("source", ""))
    best = None
    for n in ast.walk(src.tree):
        if isinstance(n, ast.ClassDef) and n.lineno <= p["line"] <= n.end_lineno and (best is None or n.lineno >= best.lineno):
            best = n
    if best is None:
        raise RefactorError("Put the caret on a class or inside one")
    return p.get("path"), src, best


def _supers(src, cls, path, project, depth, seen):
    out = []
    s = jedi.Script(src.text, path=path, project=project) if path else None
    for b in cls.bases:
        if not isinstance(b, (ast.Name, ast.Attribute)):
            continue
        d = None
        if s is not None:
            try:
                d = next(iter(s.goto(*_ref_pos(src, b), follow_imports=True)), None)
            except Exception:
                d = None
        if d is None or d.type != "class":
            out.append({"name": src.source(b), "path": None, "line": 0, "column": 0, "kind": "unresolved", "children": []})
            continue
        dpath = str(d.module_path) if d.module_path else None
        node = {"name": d.full_name or d.name, "path": dpath, "line": d.line or 0, "column": d.column or 0,
                "kind": "class" if dpath and dpath.endswith(".py") and "site-packages" not in dpath else "library", "children": []}
        key = (dpath, d.line)
        if depth < MAX_DEPTH and key not in seen and dpath and dpath.endswith(".py"):
            seen.add(key)
            bsrc = _source(dpath, {})
            bcls = next((n for n in ast.walk(bsrc.tree) if isinstance(n, ast.ClassDef) and n.lineno == d.line), None) if bsrc else None
            if bcls is not None:
                node["children"] = _supers(bsrc, bcls, dpath, project, depth + 1, seen)
        out.append(node)
    return out


def _project_modules(root):
    count = 0
    for d, dirs, files in os.walk(root):
        dirs[:] = [x for x in dirs if x not in SKIP_DIRS and not x.startswith(".")]
        for f in files:
            if f.endswith(".py"):
                yield os.path.join(d, f)
                count += 1
                if count >= MAX_FILES:
                    return


def _subs(root, path, cls_line, name, project, p, depth, seen):
    out = []
    for mpath in _project_modules(root):
        src = _source(mpath, p)
        if src is None:
            continue
        par = None
        for n in ast.walk(src.tree):
            if not isinstance(n, ast.ClassDef):
                continue
            for b in n.bases:
                last = b.attr if isinstance(b, ast.Attribute) else b.id if isinstance(b, ast.Name) else None
                if last != name:
                    continue
                try:
                    d = next(iter(jedi.Script(src.text, path=mpath, project=project).goto(*_ref_pos(src, b), follow_imports=True)), None)
                except Exception:
                    d = None
                if d is None or d.line != cls_line or not d.module_path or os.path.abspath(str(d.module_path)) != os.path.abspath(path):
                    continue
                par = par or _parents(src.tree)
                node = {**_node(src, n, par, mpath), "children": []}
                key = (mpath, n.lineno)
                if key not in seen and depth < MAX_DEPTH:
                    seen.add(key)
                    node["children"] = _subs(root, mpath, n.lineno, n.name, project, p, depth + 1, seen)
                out.append(node)
                break
    return out


def type_hierarchy(script, project, p):
    path, src, cls = _class(script, p)
    par = _parents(src.tree)
    root = _node(src, cls, par, path)
    supers = _supers(src, cls, path, project, 0, {(path, cls.lineno)})
    subs = _subs(p["root"], path, cls.lineno, cls.name, project, p, 0, {(path, cls.lineno)}) if path and p.get("root") else []
    return {"root": root, "supers": supers, "subs": subs}
