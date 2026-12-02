#!/usr/bin/env python3
"""PyTechie code-insight helper. Runs in PyTechie's private tools venv (jedi installed)
and analyses code against the *project* interpreter via jedi environments.

Protocol: JSON lines. stdin {"id", "method", "params"} -> stdout {"id", "result"|"error"}.
Positions: line is 1-based, column is 0-based (jedi convention).
"""
import ast
import itertools
import json
import os
import sys
import traceback

try:
    import jedi
except ImportError:  # outline/imports still work without jedi
    jedi = None

import pytechie_refactor as _rf  # noqa: E402  (after jedi: it imports jedi itself)
import pytechie_intentions as _in  # noqa: E402
import pytechie_generate as _gen  # noqa: E402
import pytechie_hierarchy as _hi  # noqa: E402
import pytechie_inline as _il  # noqa: E402
import pytechie_move as _mv  # noqa: E402
import pytechie_complete as _cm  # noqa: E402
import pytechie_django as _dj  # noqa: E402
import pytechie_diagram as _dg  # noqa: E402
import pytechie_duplicates as _dup  # noqa: E402
import pytechie_bdd as _bdd  # noqa: E402
import pytechie_ssr as _ssr  # noqa: E402

_envs = {}
_projects = {}


def _project(root, python):
    key = (root, python)
    if key not in _projects:
        kwargs = {}
        libs = _cm.remote_libs(python)
        if libs is not None:  # a Docker interpreter: its libraries were copied out of the image
            kwargs["added_sys_path"] = libs
        elif python and os.path.exists(python):
            kwargs["environment_path"] = python
        _projects[key] = jedi.Project(root or os.getcwd(), **kwargs)
    return _projects[key]


def _script(p):
    if jedi is None:
        raise RuntimeError("jedi is not installed in the PyTechie tools environment")
    return jedi.Script(p.get("source", ""), path=p.get("path") or None, project=_project(p.get("root"), p.get("python")))


def _loc(n):
    return {"path": str(n.module_path) if n.module_path else None, "line": n.line, "column": n.column,
            "name": n.name, "type": n.type, "module": n.module_name, "code": (n.get_line_code() or "").strip() if n.line else ""}


def complete(p):
    comps = _script(p).complete(p["line"], p["column"], fuzzy=False)
    out = []
    for i, c in enumerate(comps[:400]):
        item = {"label": c.name, "insert": c.complete, "kind": c.type, "detail": c.description}
        if i < 25:
            try:
                item["doc"] = c.docstring(fast=True)[:3000]
            except Exception:
                pass
        out.append(item)
    return out


def hover(p):
    s = _script(p)
    names = s.infer(p["line"], p["column"]) or s.help(p["line"], p["column"])
    if not names:
        return None
    n = names[0]
    sigs = []
    try:
        sigs = [x.to_string() for x in n.get_signatures()]
    except Exception:
        pass
    head = "\n".join(sigs) if sigs else f"{n.type} {n.full_name or n.name}"
    doc = n.docstring(raw=True) if sigs else n.docstring()
    return {"signature": head, "doc": doc[:6000], "type": n.type, "module": n.module_name}


def signatures(p):
    out = []
    for sig in _script(p).get_signatures(p["line"], p["column"]):
        out.append({"label": sig.to_string(), "params": [x.to_string() for x in sig.params],
                    "index": sig.index, "doc": sig.docstring(raw=True)[:3000]})
    return out


def definition(p):
    s = _script(p)
    names = s.goto(p["line"], p["column"], follow_imports=True, follow_builtin_imports=True) or s.infer(p["line"], p["column"])
    return [_loc(n) for n in names if n.line]


def references(p):
    return [_loc(n) for n in _script(p).get_references(p["line"], p["column"], include_builtins=False)[:2000]]


def rename(p):
    ref = _script(p).rename(p["line"], p["column"], new_name=p["new_name"])
    return {str(path): changed.get_new_code() for path, changed in ref.get_changed_files().items()}


def search_symbols(p):
    if jedi is None:
        return []
    q = p.get("query", "").strip()
    if not q:
        return []
    proj = _project(p.get("root"), p.get("python"))
    out = []
    for n in itertools.islice(proj.complete_search(q, all_scopes=True), 200):
        if n.module_path and str(n.module_path).startswith(p.get("root") or "/"):
            out.append(_loc(n))
    return out[:100]


# --- AST-based features (no jedi needed) ----------------------------------------------
def _node(n, kind):
    return {"name": n.name if hasattr(n, "name") else "", "kind": kind, "line": n.lineno, "column": n.col_offset,
            "endLine": getattr(n, "end_lineno", n.lineno), "children": []}


def _walk(body, in_class=False):
    items = []
    for n in body:
        if isinstance(n, ast.ClassDef):
            it = _node(n, "class")
            it["children"] = _walk(n.body, True)
            items.append(it)
        elif isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef)):
            kind = "method" if in_class else "function"
            decos = [ast.unparse(d) for d in n.decorator_list]
            if "property" in decos:
                kind = "property"
            it = _node(n, kind)
            it["detail"] = "(" + ast.unparse(n.args) + ")"
            items.append(it)
        elif isinstance(n, (ast.Assign, ast.AnnAssign)):
            targets = n.targets if isinstance(n, ast.Assign) else [n.target]
            for t in targets:
                if isinstance(t, ast.Name):
                    items.append({"name": t.id, "kind": "field" if in_class else "variable", "line": n.lineno,
                                  "column": n.col_offset, "endLine": n.lineno, "children": []})
    return items


def _is_main_guard(n):
    if not isinstance(n, ast.If):
        return False
    try:
        return ast.unparse(n.test).replace("'", '"').replace(" ", "") in ('__name__=="__main__"', '"__main__"==__name__')
    except Exception:
        return False


def outline(p):
    src = p.get("source", "")
    try:
        tree = ast.parse(src)
    except SyntaxError as e:
        return {"items": [], "error": {"line": e.lineno or 1, "column": (e.offset or 1) - 1, "message": e.msg}}
    main_line = next((n.lineno for n in tree.body if _is_main_guard(n)), None)
    tests = []
    for n in tree.body:
        if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef)) and n.name.startswith("test"):
            tests.append({"name": n.name, "line": n.lineno})
        elif isinstance(n, ast.ClassDef) and n.name.startswith("Test"):
            tests.append({"name": n.name, "line": n.lineno})
            for m in n.body:
                if isinstance(m, (ast.FunctionDef, ast.AsyncFunctionDef)) and m.name.startswith("test"):
                    tests.append({"name": f"{n.name}::{m.name}", "line": m.lineno})
    return {"items": _walk(tree.body), "mainLine": main_line, "tests": tests, "error": None}


def _class_members(d, own, found, seen, depth, project):
    """Members of class `d` (a jedi Name) not defined by the subclass, then the same for its bases."""
    if d is None or d.type != "class" or depth > 6 or d.module_name == "builtins":
        return
    key = (str(d.module_path), d.line, d.name)
    if key in seen:
        return
    seen.add(key)
    try:
        names = d.defined_names()
    except Exception:
        names = []
    for m in names:
        if m.name in own or any(f["name"] == m.name for f in found):
            continue
        kind = {"function": "method", "class": "class", "property": "property"}.get(m.type, "field")
        found.append({"name": m.name, "kind": kind, "from": d.name, "path": str(m.module_path) if m.module_path else None,
                      "line": m.line or 0, "column": m.column or 0})
    # jedi has no bases API: read the base class statement from its module and follow each base
    path = d.module_path
    if not path or not str(path).endswith(".py") or not os.path.exists(str(path)):
        return
    try:
        src = open(str(path), encoding="utf-8", errors="replace").read()
        node = next((n for n in ast.walk(ast.parse(src)) if isinstance(n, ast.ClassDef) and n.name == d.name and n.lineno == d.line), None)
    except Exception:
        return
    if node is None:
        return
    script = jedi.Script(src, path=str(path), project=project)
    for b in node.bases:
        try:
            for bd in script.goto(b.end_lineno, b.end_col_offset, follow_imports=True)[:1]:
                _class_members(bd, own, found, seen, depth + 1, project)
        except Exception:
            continue


def inherited(p):
    """{"Class@line": [members inherited from base classes, nearest base first]} for the classes of a file."""
    try:
        tree = ast.parse(p.get("source", ""))
    except SyntaxError:
        return {}
    script = _script(p)
    project = _project(p.get("root"), p.get("python"))
    out = {}
    for n in ast.walk(tree):
        if not isinstance(n, ast.ClassDef) or not n.bases:
            continue
        own = {m.name for m in n.body if isinstance(m, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef))}
        own |= {t.id for m in n.body if isinstance(m, ast.Assign) for t in m.targets if isinstance(t, ast.Name)}
        own |= {m.target.id for m in n.body if isinstance(m, ast.AnnAssign) and isinstance(m.target, ast.Name)}
        found, seen = [], set()
        for b in n.bases:
            try:
                for d in script.goto(b.end_lineno, b.end_col_offset, follow_imports=True)[:1]:
                    _class_members(d, own, found, seen, 0, project)
            except Exception:
                continue
        out[f"{n.name}@{n.lineno}"] = found
    return out


def imports(p):
    try:
        tree = ast.parse(p.get("source", ""))
    except SyntaxError:
        return []
    out = []
    for n in ast.walk(tree):
        if isinstance(n, ast.Import):
            for a in n.names:
                out.append({"module": a.name.split(".")[0], "line": n.lineno, "column": n.col_offset, "endColumn": n.end_col_offset})
        elif isinstance(n, ast.ImportFrom) and n.level == 0 and n.module:
            out.append({"module": n.module.split(".")[0], "line": n.lineno, "column": n.col_offset, "endColumn": n.end_col_offset})
    return out


def refactor(p):
    """Extract Variable / Extract Method / Inline: {path: new text}."""
    return _rf.extract_or_inline(_script(p), p)


def expressions(p):
    return _rf.expressions_at(p)


def signature(p):
    return _rf.signature(_script(p), p)


def change_signature(p):
    return _rf.change_signature(_script(p), _project(p.get("root"), p.get("python")), p)


def _script_factory(p):
    return (lambda: _script(p)) if jedi is not None else None


def intentions(p):
    """Context actions at the caret: [{id, title}]."""
    return _in.available(p, _script_factory(p))


def apply_intention(p):
    return _in.apply(p, _script_factory(p))


def generate_info(p):
    """What Generate can add to the class at the caret."""
    return _gen.info(p, inherited(p) if jedi is not None else {})


def generate_code(p):
    return _gen.generate(p, inherited(p) if jedi is not None else {})


def call_hierarchy(p):
    """Callers (or, with mode "callees", callees) of the function at the caret or p["target"]."""
    fn = _hi.callees if p.get("mode") == "callees" else _hi.callers
    return fn(_script(p), _project(p.get("root"), p.get("python")), p)


def type_hierarchy(p):
    return _hi.type_hierarchy(_script(p), _project(p.get("root"), p.get("python")), p)


def inline_target(p):
    """Whether Inline at the caret means a function (and whether the caret is on a call) or a variable."""
    return _il.target(_script(p), p)


def inline_function(p):
    return _il.inline(_script(p), _project(p.get("root"), p.get("python")), p)


def move_info(p):
    """Top-level functions, classes and variables of the module, and the one at the caret."""
    return _mv.info(p)


def move_symbols(p):
    return _mv.move(_script(p), _project(p.get("root"), p.get("python")), p)


def complete_more(p):
    """Completions jedi does not give: auto-import, override / dunder methods, docstrings, noqa codes."""
    return _cm.more(p, inherited if jedi is not None else (lambda _p: {}))


def django_info(p):
    """manage.py, settings, apps (models / views / admin), URL patterns and templates of a Django project."""
    return _dj.info(p)


def django_target(p):
    """{path, line} a template name or URL name at the caret leads to, or None."""
    return _dj.target(p)


def django_complete(p):
    """Template names, URL names, template tags and filters at the caret."""
    return _dj.complete(p)


def django_add_app(p):
    """{path, text}: the settings module with app `name` added to INSTALLED_APPS."""
    return _dj.add_app(p)


def django_register_admin(p):
    return _dj.register_admin(p)


def django_new_model(p):
    return _dj.new_model(p)


def django_new_view(p):
    return _dj.new_view(p)


def diagram_classes(p):
    """Mermaid class diagram of the classes in `paths` (files / folders)."""
    return _dg.class_diagram(p)


def diagram_fastapi(p):
    """Mermaid flowchart of the FastAPI endpoints in `paths` and their Depends() chains."""
    return _dg.fastapi_graph(p)


def find_duplicates(p):
    """Locate Duplicates: groups of repeated code in `paths`."""
    return _dup.find(p)


def bdd_steps(p):
    """Step definitions (behave, pytest-bdd) and the features pytest-bdd test modules load."""
    return _bdd.steps(p)


def bdd_create_step(p):
    """{path, text, line}: the steps file with a stub for an undefined step."""
    return _bdd.create_step(p)


def ssr_search(p):
    """Structural search: matches of a code pattern with $variables$."""
    return _ssr.search(p)


def ssr_replace(p):
    """Structural replace: {changes: {path: text}, count}."""
    return _ssr.replace(p)


def ping(p):
    return {"jedi": getattr(jedi, "__version__", None), "python": sys.version.split()[0]}


METHODS = {f.__name__: f for f in (complete, hover, signatures, definition, references, rename,
                                   search_symbols, outline, inherited, imports, refactor, expressions,
                                   signature, change_signature, intentions, apply_intention, generate_info,
                                   generate_code, call_hierarchy, type_hierarchy, inline_target, inline_function,
                                   move_info, move_symbols, complete_more, django_info, django_target,
                                   django_complete, django_add_app, django_register_admin,
                                   django_new_model, django_new_view, diagram_classes, diagram_fastapi, find_duplicates, bdd_steps,
                                   bdd_create_step, ssr_search, ssr_replace, ping)}


def main():
    for line in sys.stdin:
        try:
            req = json.loads(line)
        except ValueError:
            continue
        rid = req.get("id")
        try:
            fn = METHODS[req["method"]]
            res = fn(req.get("params") or {})
            sys.stdout.write(json.dumps({"id": rid, "result": res}, default=str) + "\n")
        except Exception as e:
            sys.stdout.write(json.dumps({"id": rid, "error": f"{type(e).__name__}: {e}",
                                         "trace": traceback.format_exc(limit=3)}) + "\n")
        sys.stdout.flush()


if __name__ == "__main__":
    main()
