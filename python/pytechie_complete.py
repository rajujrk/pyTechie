"""Completion beyond jedi: auto-import of names not imported yet, override / dunder methods after
`def `, docstring tags and sections, and Ruff codes after `# noqa:`.

The auto-import index holds the public top-level names of the project's modules, the standard
library and the installed packages (`__all__`, else defs, classes, assignments and re-exported
imports). It is built in the background on first use and cached on disk per interpreter.
"""
import ast
import builtins
import glob
import hashlib
import json
import os
import re
import subprocess
import sys
import sysconfig
import threading

import pytechie_generate as gen
from pytechie_refactor import _Src

SKIP_DIRS = {".git", ".venv", "venv", "env", "node_modules", "__pycache__", ".pytechie", ".mypy_cache", ".ruff_cache",
             ".pytest_cache", "build", "dist", "site-packages", ".tox", ".nox"}
SKIP_LIBS = {"test", "tests", "idlelib", "turtledemo", "lib2to3", "ensurepip", "pydoc_data", "this", "antigravity"}
BUILTINS = set(dir(builtins))
CACHE_DIR = os.path.expanduser("~/Library/Caches/PyTechie") if sys.platform == "darwin" else os.path.expanduser("~/.cache/pytechie")
MAX_PROJECT_FILES = 4000
KEYWORDS = {"def", "class", "if", "elif", "else", "for", "in", "is", "or", "and", "not", "return", "import", "from",
            "with", "while", "try", "except", "finally", "pass", "raise", "yield", "lambda", "global", "assert"}

DUNDERS = [
    ("__init__", "self", None, "pass"), ("__repr__", "self", "str", 'return f"{type(self).__name__}()"'),
    ("__str__", "self", "str", "return repr(self)"), ("__eq__", "self, other", "bool", "return NotImplemented"),
    ("__hash__", "self", "int", "return hash(id(self))"), ("__len__", "self", "int", "return 0"),
    ("__iter__", "self", None, "return iter(())"), ("__contains__", "self, item", "bool", "return False"),
    ("__getitem__", "self, key", None, "raise KeyError(key)"), ("__setitem__", "self, key, value", None, "pass"),
    ("__delitem__", "self, key", None, "pass"), ("__call__", "self, *args, **kwargs", None, "pass"),
    ("__enter__", "self", None, "return self"), ("__exit__", "self, exc_type, exc, tb", None, "return None"),
    ("__lt__", "self, other", "bool", "return NotImplemented"), ("__bool__", "self", "bool", "return True"),
    ("__post_init__", "self", None, "pass"), ("__getattr__", "self, name", None, "raise AttributeError(name)"),
]
DOC_TAGS = ["param", "type", "return", "rtype", "raises", "yield", "ytype"]
DOC_SECTIONS = ["Args:", "Returns:", "Raises:", "Yields:", "Examples:", "Attributes:", "Note:", "Warning:", "See Also:"]


# ---------------------------------------------------------------------------------- the index

def module_exports(text):
    """Public top-level names of a module: [(name, kind)]."""
    try:
        tree = ast.parse(text)
    except (SyntaxError, ValueError):
        return []
    all_names = None
    out = []
    for n in tree.body:
        if isinstance(n, ast.Assign) and any(isinstance(t, ast.Name) and t.id == "__all__" for t in n.targets) and isinstance(n.value, (ast.List, ast.Tuple)):
            all_names = [e.value for e in n.value.elts if isinstance(e, ast.Constant) and isinstance(e.value, str)]
        elif isinstance(n, ast.ClassDef):
            out.append((n.name, "class"))
        elif isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef)):
            out.append((n.name, "function"))
        elif isinstance(n, (ast.Assign, ast.AnnAssign)):
            for t in (n.targets if isinstance(n, ast.Assign) else [n.target]):
                if isinstance(t, ast.Name):
                    out.append((t.id, "constant" if t.id.isupper() else "variable"))
        elif isinstance(n, ast.ImportFrom) and n.module != "__future__":
            out += [(a.asname or a.name, "name") for a in n.names if a.name != "*"]
    seen, names = set(), []
    for name, kind in out:
        if name not in seen and not name.startswith("_"):
            seen.add(name)
            names.append((name, kind))
    if all_names is not None:
        kinds = dict(names)
        names = [(a, kinds.get(a, "name")) for a in all_names if not a.startswith("_")]
    return names


def _module_name(path, root):
    rel = os.path.relpath(path, root)
    if rel.startswith("..") or not rel.endswith(".py"):
        return None
    mod = rel[:-3].replace(os.sep, ".")
    return mod[: -len(".__init__")] if mod.endswith(".__init__") else mod


_project_files = {}  # path -> (mtime, module, exports)


def project_index(root):
    """{name: [(module, kind)]} for the project's own modules (cached per file by mtime)."""
    out = {}
    count = 0
    for d, dirs, files in os.walk(root):
        dirs[:] = [x for x in dirs if x not in SKIP_DIRS and not x.startswith(".")]
        for f in files:
            if not f.endswith(".py"):
                continue
            count += 1
            if count > MAX_PROJECT_FILES:
                return out
            path = os.path.join(d, f)
            try:
                mtime = os.path.getmtime(path)
            except OSError:
                continue
            hit = _project_files.get(path)
            if not hit or hit[0] != mtime:
                mod = _module_name(path, root)
                try:
                    with open(path, encoding="utf-8") as fh:
                        exports = module_exports(fh.read()) if mod else []
                except (OSError, UnicodeDecodeError):
                    exports = []
                # a module's own definitions; re-exported imports only count for packages (__init__.py)
                hit = _project_files[path] = (mtime, mod, [(n, k) for n, k in exports if k != "name" or f == "__init__.py"])
            for name, kind in hit[2]:
                out.setdefault(name, []).append((hit[1], kind))
    return out


def remote_libs(python):
    """Library folders copied out of a Docker interpreter's image, or None for a local interpreter."""
    if not python or "/remote-interpreters/" not in python:
        return None
    try:
        with open(os.path.join(os.path.dirname(os.path.dirname(python)), "spec.json"), encoding="utf-8") as f:
            return [p for p in json.load(f).get("libs", []) if os.path.isdir(p)]
    except (OSError, ValueError):
        return None


def _library_roots(python):
    """(stdlib folder, [site-packages folders]) of an interpreter, found on disk. The interpreter is
    not run: it may be a project's own binary, and indexing must not execute project code."""
    libs = remote_libs(python)
    if libs is not None:  # a container: its libraries were copied out; the standard library is PyTechie's own
        return sysconfig.get_paths()["stdlib"], libs
    exe = python or sys.executable
    real = os.path.realpath(exe)  # a venv's bin/python links into the base install, which holds the stdlib
    base = os.path.dirname(os.path.dirname(real))
    found = [d for d in sorted(glob.glob(os.path.join(base, "lib", "python3*"))) + [os.path.join(base, "Lib")] if os.path.isfile(os.path.join(d, "os.py"))]
    tag = re.match(r"python3\.\d+t?", os.path.basename(real))  # python3.12, when the binary is named for its version
    stdlib = next((d for d in found if tag and os.path.basename(d) == tag.group()), found[-1] if found else sysconfig.get_paths()["stdlib"])
    version = os.path.basename(stdlib) if stdlib.startswith(base) else None  # one prefix can hold several versions (Homebrew)
    prefix = os.path.dirname(os.path.dirname(exe))
    sites = [s for s in glob.glob(os.path.join(prefix, "lib", "python3*", "site-packages")) if version in (None, os.path.basename(os.path.dirname(s)))]
    return stdlib, sorted(sites + glob.glob(os.path.join(prefix, "Lib", "site-packages")))


def _library_modules(folder, stdlib):
    for entry in sorted(os.listdir(folder)):
        if entry.startswith(("_", ".")) or entry in SKIP_LIBS or entry.endswith((".dist-info", ".egg-info", ".pth", ".data")):
            continue
        path = os.path.join(folder, entry)
        if entry.endswith(".py"):
            yield entry[:-3], path
        elif os.path.isdir(path) and os.path.exists(os.path.join(path, "__init__.py")):
            yield entry, os.path.join(path, "__init__.py")
        elif not stdlib and entry.endswith(".so") and "." in entry:
            yield entry.split(".")[0], None


def build_library_index(python):
    stdlib, sites = _library_roots(python)
    names, modules = {}, {}
    for folder, is_std in [(stdlib, True)] + [(s, False) for s in sites]:
        if not folder or not os.path.isdir(folder):
            continue
        for mod, path in _library_modules(folder, is_std):
            if not mod.isidentifier() or mod in modules:
                continue
            modules[mod] = "stdlib" if is_std else "package"
            if path is None:
                continue
            try:
                if os.path.getsize(path) > 600_000:
                    continue
                with open(path, encoding="utf-8") as fh:
                    exports = module_exports(fh.read())
            except (OSError, UnicodeDecodeError):
                continue
            for name, kind in exports[:400]:
                names.setdefault(name, []).append((mod, kind, modules[mod]))
    return {"names": names, "modules": modules}


_libs = {}  # python -> index, or "building"
_lock = threading.Lock()


def _cache_file(python):
    """Cache file for an interpreter's index; installing packages changes site-packages and so the key."""
    exe = python or sys.executable
    prefix = os.path.dirname(os.path.dirname(exe))
    sites = sorted(glob.glob(os.path.join(prefix, "lib", "python*", "site-packages")))
    key = exe + "|" + "|".join(f"{s}:{os.path.getmtime(s)}" for s in sites)
    return os.path.join(CACHE_DIR, "completion-" + hashlib.sha1(key.encode()).hexdigest()[:16] + ".json")


def library_index(python):
    """The library index, or None while it is still being built in the background."""
    with _lock:
        hit = _libs.get(python)
        if hit is not None:
            return None if hit == "building" else hit
        _libs[python] = "building"
    cache = _cache_file(python)
    try:
        with open(cache, encoding="utf-8") as fh:
            index = json.load(fh)
        with _lock:
            _libs[python] = index
        return index
    except (OSError, ValueError):
        pass

    def build():
        index = build_library_index(python)
        try:
            os.makedirs(CACHE_DIR, exist_ok=True)
            with open(cache, "w", encoding="utf-8") as fh:
                json.dump(index, fh)
        except OSError:
            pass
        with _lock:
            _libs[python] = index

    threading.Thread(target=build, daemon=True).start()
    return None


# ------------------------------------------------------------------------------ completions

def _line_before(p):
    lines = p.get("source", "").split("\n")
    line = lines[p["line"] - 1] if 0 < p["line"] <= len(lines) else ""
    return line[: p["column"]]


def _in_string_or_comment(before):
    quote = None
    i = 0
    while i < len(before):
        ch = before[i]
        if quote:
            if ch == "\\":
                i += 1
            elif before.startswith(quote, i):
                i += len(quote) - 1
                quote = None
        elif before.startswith(('"""', "'''"), i):
            quote = before[i:i + 3]
            i += 2
        elif ch in "\"'":
            quote = ch
        elif ch == "#":
            return True
        i += 1
    return quote is not None


def _import_edit(source, module, name):
    """Where and what to insert so `name` is imported: extend `from module import ...` or add a line."""
    try:
        tree = ast.parse(source)
    except SyntaxError:
        tree = None
    lines = source.split("\n")
    after = 0  # 1-based line after which to insert (0 = top)
    if tree is not None:
        for n in tree.body:
            if isinstance(n, ast.ImportFrom) and n.module == module and n.level == 0 and n.lineno == n.end_lineno \
                    and "(" not in lines[n.lineno - 1] and not any(a.name == "*" for a in n.names):
                end = len(lines[n.lineno - 1].split("#")[0].rstrip())
                return {"line": n.lineno, "column": end + 1, "text": f", {name}"}
        for n in tree.body:
            if isinstance(n, (ast.Import, ast.ImportFrom)):
                after = n.end_lineno
            elif after == 0 and isinstance(n, ast.Expr) and isinstance(n.value, ast.Constant) and isinstance(n.value.value, str):
                after = n.end_lineno
            else:
                break
    text = f"import {module}" if name == module else f"from {module} import {name}"
    blank = "\n" if after == 0 and source.strip() else ""
    return {"line": after + 1, "column": 1, "text": text + "\n" + blank}


def auto_import(p):
    before = _line_before(p)
    m = re.search(r"(?<![\w.])([A-Za-z_]\w*)$", before)
    if not m or len(m.group(1)) < 2 or m.group(1) in KEYWORDS or _in_string_or_comment(before) or re.match(r"\s*(from|import)\s", before):
        return []
    prefix = m.group(1)
    source = p.get("source", "")
    lines = source.split("\n")
    try:
        lines[p["line"] - 1] = lines[p["line"] - 1][: p["column"] - len(prefix)] + lines[p["line"] - 1][p["column"]:]
        defined = {x.id for x in ast.walk(ast.parse("\n".join(lines))) if isinstance(x, ast.Name)}
        defined |= {(a.asname or a.name).split(".")[0] for x in ast.walk(ast.parse("\n".join(lines))) if isinstance(x, (ast.Import, ast.ImportFrom)) for a in x.names}
    except SyntaxError:
        defined = set(re.findall(r"\b[A-Za-z_]\w*\b", source)) - {prefix}
    defined |= BUILTINS
    here = _module_name(p["path"], p["root"]) if p.get("path") and p.get("root") else None
    low = prefix.lower()
    found = []
    if p.get("root"):
        for name, entries in project_index(p["root"]).items():
            if name.lower().startswith(low) and name not in defined:
                found += [(0, name, mod, kind) for mod, kind in entries if mod and mod != here]
    lib = library_index(p.get("python"))
    if lib:
        for name, entries in lib["names"].items():
            if name.lower().startswith(low) and name not in defined:
                found += [(1 if origin == "stdlib" else 2, name, mod, kind) for mod, kind, origin in entries]
        for mod, origin in lib["modules"].items():
            if mod.lower().startswith(low) and mod not in defined:
                found.append((1 if origin == "stdlib" else 2, mod, mod, "module"))
    found.sort(key=lambda f: (f[1] != prefix, f[0], len(f[1]), f[1], f[2]))
    return [{"label": name, "kind": kind, "detail": f"import {mod}" if kind == "module" else f"from {mod}", "insert": name,
             "importEdit": _import_edit(source, mod, name), "group": "import", "rank": rank} for rank, name, mod, kind in found[:80]]


def _snippet(text):
    return text.replace("\\", "\\\\").replace("$", "\\$").replace("}", "\\}")


def override_items(p, inherited):
    before = _line_before(p)
    m = re.match(r"^(\s*)(async\s+)?def\s+(\w*)$", before)
    if not m:
        return []
    lines = p.get("source", "").split("\n")
    lines[p["line"] - 1] = m.group(1) + "pass"  # what is being typed does not parse yet
    patched = dict(p, source="\n".join(lines))
    try:
        ctx = gen._context(patched, inherited(patched))
    except (SyntaxError, ValueError):
        return []
    if ctx is None:
        return []
    _src, cls, methods, _fields, _dunders = ctx
    defined = {s.name for s in cls.body if isinstance(s, (ast.FunctionDef, ast.AsyncFunctionDef))}
    typed_async = bool(m.group(2))
    out = []
    for meth in methods:
        if meth["kind"] != "method" or meth["async"] != typed_async or meth["name"] in defined:
            continue
        stub = gen._stub(meth, "", "\t", implement=False)
        head = stub[-2][len("async def " if meth["async"] else "def "):]
        out.append({"label": meth["name"], "kind": "method", "detail": f"override {meth['from']}.{meth['name']}{meth['signature']}",
                    "insert": _snippet(head) + "\n" + _snippet(stub[-1]) + "$0", "snippet": True, "group": "override"})
    if not typed_async:
        for name, params, ret, body in DUNDERS:
            if name in defined or any(o["label"] == name for o in out):
                continue
            head = f"{name}({params})" + (f" -> {ret}" if ret else "") + ":"
            out.append({"label": name, "kind": "method", "detail": f"special method {name}({params})",
                        "insert": _snippet(head) + "\n\t${0:" + _snippet(body) + "}", "snippet": True, "group": "dunder"})
    return out


def docstring_items(p):
    try:
        src = _Src(p.get("source", ""))
    except (SyntaxError, ValueError):
        return []
    caret = src.char_off(p["line"], p["column"])
    fn = None
    for n in ast.walk(src.tree):
        if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef)) and n.body and isinstance(n.body[0], ast.Expr) \
                and isinstance(n.body[0].value, ast.Constant) and isinstance(n.body[0].value.value, str):
            a, b = src.seg(n.body[0])
            if a < caret < b:
                fn = n
    if fn is None:
        return []
    a = fn.args
    params = [x.arg for x in a.posonlyargs + a.args + a.kwonlyargs + [v for v in (a.vararg, a.kwarg) if v] if x.arg not in ("self", "cls")]
    before = _line_before(p)
    if re.search(r":(param|type)\s+\w*$", before):
        return [{"label": x, "kind": "param", "detail": "parameter", "insert": x, "group": "docstring"} for x in params]
    if re.search(r"(^|\s):\w*$", before):
        return [{"label": t, "kind": "keyword", "detail": "docstring field", "insert": t, "group": "docstring"} for t in DOC_TAGS]
    if re.match(r"^\s*\w*$", before):
        return [{"label": s, "kind": "keyword", "detail": "docstring section", "insert": s, "group": "docstring"} for s in DOC_SECTIONS] + \
               [{"label": f"{x}:", "kind": "param", "detail": "parameter", "insert": f"{x}: ", "group": "docstring"} for x in params]
    return []


_ruff_rules = None


def noqa_items(p):
    before = _line_before(p)
    if not re.search(r"#\s*noqa:\s*(?:[A-Z]+\d*\s*,\s*)*[A-Z]*\d*$", before):
        return []
    global _ruff_rules
    if _ruff_rules is None:
        ruff = os.path.join(os.path.dirname(sys.executable), "ruff")
        try:
            out = subprocess.run([ruff, "rule", "--all", "--output-format", "json"], capture_output=True, text=True, timeout=30).stdout
            _ruff_rules = [(r["code"], r.get("name", ""), r.get("summary", "")) for r in json.loads(out)]
        except Exception:
            _ruff_rules = []
    return [{"label": code, "kind": "constant", "detail": name, "doc": summary, "insert": code, "group": "noqa"} for code, name, summary in _ruff_rules]


def more(p, inherited):
    """The extra completions that apply at the caret (one kind at a time, most specific first)."""
    for fn in (noqa_items, docstring_items):
        items = fn(p)
        if items:
            return items
    return override_items(p, inherited) or auto_import(p)
