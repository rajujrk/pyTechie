"""Diagrams read from the sources with `ast` (nothing is imported or run).

class_diagram() — a Mermaid classDiagram of the classes in files / packages: inheritance, fields (class body and
                  self.x assignments), methods with visibility, and associations between the classes shown.
fastapi_graph() — a Mermaid flowchart of FastAPI endpoints and the Depends(...) chains they use.
"""
import ast
import os
import re

SKIP = {".git", ".venv", "venv", "env", "__pycache__", "node_modules", ".tox", "build", "dist", ".pytechie",
        ".mypy_cache", ".ruff_cache", ".pytest_cache", "site-packages"}
MAX_CLASSES = 80
COLLECTIONS = re.compile(r"\b(list|List|set|Set|frozenset|FrozenSet|tuple|Tuple|Sequence|Iterable|Iterator|dict|Dict|Mapping|deque)\b")
HTTP = {"get", "post", "put", "delete", "patch", "options", "head", "trace", "api_route", "websocket"}


def _files(paths):
    seen = set()
    for p in paths:
        if os.path.isdir(p):
            for folder, dirs, files in os.walk(p):
                dirs[:] = sorted(d for d in dirs if d not in SKIP and not d.startswith("."))
                for f in sorted(files):
                    path = os.path.join(folder, f)
                    if f.endswith(".py") and path not in seen:
                        seen.add(path)
                        yield path
        elif p.endswith((".py", ".pyi")) and os.path.isfile(p) and p not in seen:
            seen.add(p)
            yield p


def _trees(p):
    """(path, tree) for the requested files; an open editor's unsaved text wins over the file."""
    sources = p.get("sources") or {}
    for path in _files(p.get("paths") or [p.get("root") or "."]):
        try:
            if path in sources:
                text = sources[path]
            else:
                with open(path, encoding="utf-8") as f:
                    text = f.read()
            yield path, ast.parse(text)
        except (OSError, SyntaxError, UnicodeDecodeError, ValueError):
            continue


def _ann(node):
    """Annotation source: a string annotation unquoted."""
    if node is None:
        return ""
    return node.value if isinstance(node, ast.Constant) and isinstance(node.value, str) else ast.unparse(node)


def _text(node):
    """Annotation for a Mermaid member: generics as ~T~ (Mermaid's notation), no characters it parses."""
    return re.sub(r"[{}\"<>]", "", _ann(node)).replace("[", "~").replace("]", "~")


def _vis(name):
    if name.startswith("__") and name.endswith("__"):
        return "+"
    if name.startswith("__"):
        return "-"
    return "#" if name.startswith("_") else "+"


def _decorators(fn):
    return {ast.unparse(d).split("(")[0].split(".")[-1] for d in fn.decorator_list}


def _self_attrs(fn, fields):
    """self.x = ... / self.x: T = ... in a method; `self.x = x` takes the annotation of the parameter x."""
    params = {a.arg: a.annotation for a in fn.args.posonlyargs + fn.args.args + fn.args.kwonlyargs if a.annotation is not None}
    for n in ast.walk(fn):
        if isinstance(n, ast.AnnAssign):
            targets, ann = [n.target], n.annotation
        elif isinstance(n, ast.Assign):
            targets, ann = n.targets, params.get(n.value.id) if isinstance(n.value, ast.Name) else None
        else:
            continue
        for t in targets:
            if isinstance(t, ast.Attribute) and isinstance(t.value, ast.Name) and t.value.id == "self":
                if fields.get(t.attr) is None:
                    fields[t.attr] = ann


def _class_info(cls):
    """Fields (name -> annotation node or None), methods and the stereotype of a class."""
    fields, methods = {}, []
    for st in cls.body:
        if isinstance(st, ast.AnnAssign) and isinstance(st.target, ast.Name):
            fields.setdefault(st.target.id, st.annotation)
        elif isinstance(st, ast.Assign):
            for t in st.targets:
                if isinstance(t, ast.Name) and not (t.id.startswith("__") and t.id.endswith("__")):
                    fields.setdefault(t.id, None)
        elif isinstance(st, (ast.FunctionDef, ast.AsyncFunctionDef)):
            decs = _decorators(st)
            if "property" in decs or "cached_property" in decs:
                fields.setdefault(st.name, st.returns)
            elif not {"setter", "deleter"} & decs:
                methods.append(st)
                _self_attrs(st, fields)
    bases = [ast.unparse(b) for b in cls.bases]
    decs = _decorators(cls)
    if "dataclass" in decs:
        stereotype = "dataclass"
    elif any(re.search(r"\b(Enum|IntEnum|StrEnum|Flag|IntFlag)$", b) for b in bases):
        stereotype = "enumeration"
    elif any(re.search(r"\bProtocol\b", b) for b in bases):
        stereotype = "interface"
    elif any(re.search(r"\bABC\b", b) for b in bases) or any("abstractmethod" in _decorators(m) for m in methods):
        stereotype = "abstract"
    else:
        stereotype = None
    return fields, methods, stereotype


def _method_line(fn):
    decs = _decorators(fn)
    args = fn.args.posonlyargs + fn.args.args
    if "staticmethod" not in decs and args:
        args = args[1:]  # self / cls
    names = [a.arg for a in args] + (["*" + fn.args.vararg.arg] if fn.args.vararg else []) + \
        [a.arg for a in fn.args.kwonlyargs] + (["**" + fn.args.kwarg.arg] if fn.args.kwarg else [])
    marker = "*" if "abstractmethod" in decs else "$" if {"staticmethod", "classmethod"} & decs else ""
    ret = _text(fn.returns)
    return f"{_vis(fn.name)}{fn.name}({', '.join(names)}){marker}{' ' + ret if ret else ''}"


def _module(path, root):
    rel = os.path.relpath(path, root) if root else os.path.basename(path)
    mod = rel[:-3].replace(os.sep, ".")
    return mod[: -len(".__init__")] if mod.endswith(".__init__") else mod


def class_diagram(p):
    """{mermaid, classes: [{id, name, path, line, module}], truncated}; mermaid is None without classes."""
    root = p.get("root") or ""
    found = [(node.name, path, node) for path, tree in _trees(p) for node in tree.body if isinstance(node, ast.ClassDef)]
    truncated = len(found) > MAX_CLASSES
    found = found[:MAX_CLASSES]
    if not found:
        return {"mermaid": None, "classes": [], "truncated": False}
    ids, classes, used = {}, [], set()
    for name, path, node in found:
        cid = name if name not in used else f"{name}_{len(used) + 1}"  # the same name in two modules
        used.add(cid)
        ids[(path, name)] = cid
        classes.append({"id": cid, "name": name, "path": path, "line": node.lineno, "module": _module(path, root)})
    by_name = {}
    for (_, name), cid in ids.items():
        by_name.setdefault(name, cid)
    lines, rels, external = ["classDiagram"], [], set()
    for name, path, node in found:
        cid = ids[(path, name)]
        fields, methods, stereotype = _class_info(node)
        lines.append(f"  class {cid} {{")
        if stereotype:
            lines.append(f"    <<{stereotype}>>")
        for f, ann in fields.items():
            t = _text(ann)
            lines.append(f"    {_vis(f)}{f}{': ' + t if t else ''}")
        lines += [f"    {_method_line(m)}" for m in methods]
        lines.append("  }")
        for b in node.bases:
            base = ast.unparse(b).split("[")[0].split(".")[-1]
            if base in ("object", "Generic"):
                continue
            target = by_name.get(base)
            if target is None:  # a library class: shown by name
                external.add(base)
                target = base
            rels.append(f"  {target} <|-- {cid}")
        for f, ann in fields.items():
            text = _ann(ann)
            for word in sorted(set(re.findall(r"[A-Za-z_]\w*", text))):
                if word in by_name and by_name[word] != cid:
                    many = ' "*"' if COLLECTIONS.search(text) else ""
                    rels.append(f"  {cid} -->{many} {by_name[word]} : {f}")
    for e in sorted(external - set(by_name)):
        lines += [f"  class {e} {{", "    <<library>>", "  }"]
    return {"mermaid": "\n".join(lines + list(dict.fromkeys(rels))), "classes": classes, "truncated": truncated}


# ------------------------------------------------------------------------------------ FastAPI dependency graph
def _depends_target(call):
    """The callable a Depends(...) / Security(...) call names: its name, "" for Depends() alone, None otherwise."""
    if isinstance(call, ast.Call) and ast.unparse(call.func).split(".")[-1] in ("Depends", "Security"):
        arg = call.args[0] if call.args else next((k.value for k in call.keywords if k.arg == "dependency"), None)
        return ast.unparse(arg).split(".")[-1] if arg is not None else ""
    return None


def _base_name(node):
    return ast.unparse(node).split("[")[0].split(".")[-1]


def _deps(fn):
    """Names of the dependencies a function or an endpoint declares in its parameters."""
    out = []
    positional = fn.args.posonlyargs + fn.args.args
    args = positional + fn.args.kwonlyargs
    defaults = [None] * (len(positional) - len(fn.args.defaults)) + list(fn.args.defaults) + list(fn.args.kw_defaults)
    for a, d in zip(args, defaults):
        t = _depends_target(d)
        if t == "" and a.annotation is not None:  # x: Service = Depends()
            t = _base_name(a.annotation)
        if t is None and isinstance(a.annotation, ast.Subscript) and _base_name(a.annotation.value) == "Annotated":
            elts = a.annotation.slice.elts if isinstance(a.annotation.slice, ast.Tuple) else []
            for e in elts[1:]:
                t = _depends_target(e)
                if t == "":
                    t = _base_name(elts[0])
                if t:
                    break
        if t:
            out.append(t)
    return out


def _q(s):
    return '"' + s.replace('"', "#quot;") + '"'


def fastapi_graph(p):
    """{mermaid, nodes: [{id, name, path, line}], endpoints}; mermaid is None without endpoints."""
    callables, endpoints = {}, []
    for path, tree in _trees(p):
        for node in ast.walk(tree):
            if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
                callables.setdefault(node.name, (path, node))
            if not isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
                continue
            for dec in node.decorator_list:
                if not (isinstance(dec, ast.Call) and isinstance(dec.func, ast.Attribute) and dec.func.attr in HTTP):
                    continue
                route = next((a.value for a in dec.args[:1] if isinstance(a, ast.Constant) and isinstance(a.value, str)),
                             next((k.value.value for k in dec.keywords if k.arg == "path" and isinstance(k.value, ast.Constant)), "?"))
                method = "ROUTE" if dec.func.attr == "api_route" else dec.func.attr.upper()
                extra = [t for k in dec.keywords if k.arg == "dependencies" and isinstance(k.value, (ast.List, ast.Tuple))
                         for t in (_depends_target(e) for e in k.value.elts) if t]
                endpoints.append((f"{method} {route}", node.name, path, node, extra))
    if not endpoints:
        return {"mermaid": None, "nodes": [], "endpoints": 0}
    lines, nodes, seen, edges = ["flowchart LR"], [], set(), []

    def sub_deps(node):
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            return _deps(node)
        init = next((m for m in node.body if isinstance(m, (ast.FunctionDef, ast.AsyncFunctionDef)) and m.name == "__init__"), None)
        return _deps(init) if init else []  # a class dependency: its __init__ parameters

    def dep_node(name, depth=0):
        nid = "D_" + re.sub(r"\W", "_", name)
        if nid in seen:
            return nid
        seen.add(nid)
        where = callables.get(name)
        lines.append(f"  {nid}({_q(name + '()')})")
        nodes.append({"id": nid, "name": name, "path": where[0] if where else None, "line": where[1].lineno if where else None})
        if where and depth < 12:
            for d in sub_deps(where[1]):
                edges.append(f"  {nid} --> {dep_node(d, depth + 1)}")
        return nid

    for i, (label, fname, path, node, extra) in enumerate(endpoints):
        eid = f"E{i}"
        lines.append(f"  {eid}[{_q(label)}]")
        nodes.append({"id": eid, "name": f"{label} → {fname}", "path": path, "line": node.lineno})
        for d in _deps(node) + extra:
            edges.append(f"  {eid} --> {dep_node(d)}")
    return {"mermaid": "\n".join(lines + list(dict.fromkeys(edges))), "nodes": nodes, "endpoints": len(endpoints)}
