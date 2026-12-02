"""Inline Function / Method: every call (or one call) is replaced by the function's body.

The body is copied as written: parameters become the call's arguments (a simple argument is
substituted, anything else is assigned to the parameter first), locals that would clash with names
at the call site are renamed, and the last `return` becomes the value of the call. Calls in other
modules get the imports the body needs. When every reference was a call that got inlined, the
function and the imports of it are removed.

Refused, with the reason: async functions, generators, decorated or recursive functions,
*args / **kwargs, `global` / `nonlocal`, and a `return` anywhere but at the end of the body.
"""
import ast
import builtins
import io
import os
import tokenize

from pytechie_refactor import RefactorError, _apply, _def_tokens, _parents, _read, _Src

try:
    import jedi
except ImportError:
    jedi = None

FUNCS = (ast.FunctionDef, ast.AsyncFunctionDef)
SCOPES = (ast.FunctionDef, ast.AsyncFunctionDef, ast.Lambda, ast.ClassDef)
BUILTINS = set(dir(builtins))
ATOMS = (ast.Name, ast.Constant, ast.Attribute, ast.Subscript, ast.Call, ast.List, ast.Dict, ast.Set,
         ast.ListComp, ast.DictComp, ast.SetComp, ast.GeneratorExp, ast.JoinedStr)


def _scope_nodes(fn):
    """The function's own nodes: nested functions / lambdas / classes are yielded but not entered."""
    stack = list(fn.body)
    while stack:
        n = stack.pop()
        yield n
        if not isinstance(n, SCOPES):
            stack.extend(ast.iter_child_nodes(n))


def _bound_names(nodes):
    out = set()
    for n in nodes:
        if isinstance(n, ast.Name) and isinstance(n.ctx, (ast.Store, ast.Del)):
            out.add(n.id)
        elif isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
            out.add(n.name)
        elif isinstance(n, (ast.Import, ast.ImportFrom)):
            out.update((a.asname or a.name).split(".")[0] for a in n.names)
        elif isinstance(n, ast.ExceptHandler) and n.name:
            out.add(n.name)
    return out


class _Function:
    """What inlining needs to know about the function being inlined."""

    def __init__(self, path, src, fn, method):
        self.path, self.src, self.fn, self.method = path, src, fn, method
        if isinstance(fn, ast.AsyncFunctionDef):
            raise RefactorError(f"{fn.name}() is async; it cannot be inlined")
        if fn.decorator_list:
            raise RefactorError(f"{fn.name}() is decorated; it cannot be inlined")
        a = fn.args
        if a.vararg or a.kwarg:
            raise RefactorError(f"{fn.name}() takes *args or **kwargs; it cannot be inlined")
        body = list(fn.body)
        if body and isinstance(body[0], ast.Expr) and isinstance(body[0].value, ast.Constant) and isinstance(body[0].value.value, str):
            body = body[1:]  # the docstring stays behind
        nodes = list(_scope_nodes(fn))
        for n in nodes:
            if isinstance(n, (ast.Yield, ast.YieldFrom, ast.Await)):
                raise RefactorError(f"{fn.name}() is a generator or awaits; it cannot be inlined")
            if isinstance(n, (ast.Global, ast.Nonlocal)):
                raise RefactorError(f"{fn.name}() uses global / nonlocal; it cannot be inlined")
        for n in ast.walk(fn):
            if (isinstance(n, ast.Name) and n.id == fn.name and isinstance(n.ctx, ast.Load)) or (
                    method and isinstance(n, ast.Attribute) and n.attr == fn.name and isinstance(n.value, ast.Name) and n.value.id == a.args[0].arg):
                raise RefactorError(f"{fn.name}() calls itself; it cannot be inlined")
        returns = [n for n in nodes if isinstance(n, ast.Return)]
        self.final = body[-1] if body and isinstance(body[-1], ast.Return) else None
        if any(r is not self.final for r in returns):
            raise RefactorError(f"{fn.name}() returns from more than one place; only a single return at its end can be inlined")
        self.stmts = body[:-1] if self.final else body
        self.params = [x.arg for x in a.posonlyargs + a.args + a.kwonlyargs]
        defaults = [None] * (len(a.posonlyargs) + len(a.args) - len(a.defaults)) + list(a.defaults) + list(a.kw_defaults)
        self.defaults = {p: d for p, d in zip(self.params, defaults) if d is not None}
        self.locals = _bound_names(nodes) - set(self.params)
        self.assigned = _bound_names(nodes)
        bound_inside = {x.arg for n in ast.walk(fn) if isinstance(n, (ast.Lambda, ast.FunctionDef, ast.AsyncFunctionDef)) and n is not fn
                        for x in n.args.posonlyargs + n.args.args + n.args.kwonlyargs}
        bound_inside |= {x.id for c in ast.walk(fn) if isinstance(c, ast.comprehension) for x in ast.walk(c.target) if isinstance(x, ast.Name)}
        loads = {n.id for n in ast.walk(fn) if isinstance(n, ast.Name) and isinstance(n.ctx, ast.Load)}
        self.free = loads - self.assigned - set(self.params) - bound_inside - BUILTINS
        line = src.lines[(body[0] if body else fn.body[0]).lineno - 1]
        self.indent = line[: len(line) - len(line.lstrip())]
        self.roots = self.stmts + ([self.final] if self.final else [])

    def occurrences(self, name):
        """Offsets of every use of `name` in the copied body (names and nested parameters)."""
        out = []
        for root in self.roots:
            for n in ast.walk(root):
                if isinstance(n, ast.Name) and n.id == name:
                    a = self.src.seg(n)[0]
                    out.append((a, a + len(name)))
                elif isinstance(n, ast.arg) and n.arg == name:
                    a = self.src.off(n.lineno, n.col_offset)
                    out.append((a, a + len(name)))
        return out

    def multiline_strings(self):
        first = self.roots[0].lineno if self.roots else 0
        try:
            toks = tokenize.generate_tokens(io.StringIO(self.src.text).readline)
            return any(t.type == tokenize.STRING and t.start[0] != t.end[0] and first <= t.start[0] <= self.fn.end_lineno for t in toks)
        except (tokenize.TokenError, SyntaxError):
            return True


def _module_name(path, root):
    if not root or not path:
        return None
    rel = os.path.relpath(path, root)
    if rel.startswith("..") or not rel.endswith(".py"):
        return None
    mod = rel[:-3].replace(os.sep, ".")
    return mod[: -len(".__init__")] if mod.endswith(".__init__") else mod


def _import_lines(f, root):
    """name -> import statement text, for the module-level names the function's body may use."""
    out = {}
    defmod = _module_name(f.path, root)
    for n in f.src.tree.body:
        if isinstance(n, ast.Import):
            for a in n.names:
                out[(a.asname or a.name).split(".")[0]] = f"import {a.name}" + (f" as {a.asname}" if a.asname else "")
        elif isinstance(n, ast.ImportFrom) and n.level == 0 and n.module:
            for a in n.names:
                out[a.asname or a.name] = f"from {n.module} import {a.name}" + (f" as {a.asname}" if a.asname else "")
        elif isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)) and defmod:
            out[n.name] = f"from {defmod} import {n.name}"
        elif isinstance(n, (ast.Assign, ast.AnnAssign)) and defmod:
            for t in (n.targets if isinstance(n, ast.Assign) else [n.target]):
                for x in ast.walk(t):
                    if isinstance(x, ast.Name):
                        out[x.id] = f"from {defmod} import {x.id}"
    return out


def _module_bindings(tree):
    return _bound_names(tree.body)


def _is_simple(node):
    while isinstance(node, ast.Attribute):
        node = node.value
    return isinstance(node, (ast.Name, ast.Constant))


def _fresh(name, taken):
    i = 1
    while f"{name}_{i}" in taken:
        i += 1
    return f"{name}_{i}"


def _caller_scope(s, call, par):
    """(names used anywhere in the calling scope, names bound locally there; None at module level)."""
    up = par.get(call)
    while up is not None and not isinstance(up, (ast.FunctionDef, ast.AsyncFunctionDef, ast.Lambda)):
        up = par.get(up)
    if up is None or isinstance(up, ast.Lambda):
        return {n.id for n in ast.walk(s.tree) if isinstance(n, ast.Name)} | _module_bindings(s.tree), None
    a = up.args
    args = {x.arg for x in a.posonlyargs + a.args + a.kwonlyargs + [v for v in (a.vararg, a.kwarg) if v]}
    used = {n.id for n in ast.walk(up) if isinstance(n, ast.Name)} | args
    return used, _bound_names(_scope_nodes(up)) | args


def _inline_call(f, s, call, par, bound, root, same_file, need):
    """(edit (start, end, text), None) for one call, or (None, reason). The edit replaces the call
    (a function that only returns an expression) or the whole statement the call makes up."""
    stmt = call
    while stmt is not None and not isinstance(stmt, ast.stmt):
        stmt = par.get(stmt)
    if any(isinstance(x, ast.Starred) for x in call.args) or any(k.arg is None for k in call.keywords):
        return None, "unpacks *args / **kwargs"
    params = list(f.params)
    args = {}
    if bound:
        args[params[0]] = call.func.value
        params = params[1:]
    kwonly = {x.arg for x in f.fn.args.kwonlyargs}
    names = [p for p in params if p not in kwonly]
    if len(call.args) > len(names):
        return None, "passes more arguments than the function takes"
    for p, x in zip(names, call.args):
        args[p] = x
    for k in call.keywords:
        if k.arg not in f.params or k.arg in args:
            return None, f"passes '{k.arg}', which the function does not take"
        args[k.arg] = k.value
    text_of = {}
    for p in f.params:
        if p in args:
            text_of[p] = (s.source(args[p]), args[p], False)
        elif p in f.defaults:
            text_of[p] = (f.src.source(f.defaults[p]), f.defaults[p], True)
        else:
            return None, f"has no value for '{p}'"

    used, caller_locals = _caller_scope(s, call, par)
    if caller_locals is not None and f.free & caller_locals:
        return None, f"the function uses '{sorted(f.free & caller_locals)[0]}', which means something else at this call"
    needed = {}
    if not same_file:
        have = _module_bindings(s.tree)
        lines = _import_lines(f, root)
        for name in sorted(f.free):
            if name in have:
                continue  # already bound here (taken to be the same thing)
            if name not in lines:
                return None, f"the function uses '{name}', which cannot be imported here"
            needed[name] = lines[name]

    # what the call is in its statement
    prefix = None
    if isinstance(stmt, ast.Expr) and stmt.value is call:
        kind = "expr"
    elif isinstance(stmt, (ast.Assign, ast.AnnAssign, ast.AugAssign)) and stmt.value is call:
        kind, prefix = "assign", s.text[s.seg(stmt)[0]:s.seg(call)[0]]
    elif isinstance(stmt, ast.Return) and stmt.value is call:
        kind = "return"
    elif not f.stmts and f.final is not None:
        kind = "value"
    else:
        return None, "is part of a larger expression and the function has more than a return statement"
    if kind != "value":
        a, b = s.seg(stmt)
        line_start = s.starts[stmt.lineno - 1]
        line_end = min(s.starts[stmt.end_lineno] - 1, len(s.text))
        rest = s.text[b:line_end].strip()
        if s.text[line_start:a].strip() or (rest and not rest.startswith("#")):
            return None, "shares its line with other code"
    line = s.lines[stmt.lineno - 1]
    ind = line[: len(line) - len(line.lstrip())]
    if kind != "value" and ind != f.indent and f.multiline_strings():
        return None, "the function has a multi-line string that would change with the indentation"

    # renames: locals that clash with the caller's names, then the parameters
    taken = set(used) | f.assigned | set(f.params) | f.free
    edits, pre = [], []
    for local in sorted(f.locals):
        if local in used:
            new = _fresh(local, taken)
            taken.add(new)
            edits += [(x, y, new) for x, y in f.occurrences(local)]
    stores = {n.id for r in f.roots for n in ast.walk(r) if isinstance(n, ast.Name) and isinstance(n.ctx, ast.Store)}
    for p in f.params:
        text, node, is_default = text_of[p]
        occ = f.occurrences(p)
        if not occ:
            if not is_default and not _is_simple(node) and kind != "value":
                pre.append(f"{p if p not in used else _fresh(p, taken)} = {text}")  # keep the argument's side effects
            continue
        if _is_simple(node) and p not in stores and "\n" not in text and not (is_default and isinstance(node, ast.Name)):
            edits += [(x, y, text) for x, y in occ]
        elif kind == "value":
            if len(occ) > 1:
                return None, f"the argument for '{p}' would be evaluated more than once"
            edits += [(x, y, text if isinstance(node, ATOMS) else f"({text})") for x, y in occ]
        else:
            name = p if p not in used else _fresh(p, taken)
            taken.add(name)
            if name != p:
                edits += [(x, y, name) for x, y in occ]
            pre.append(f"{name} = {text}")

    def copy(a, b):
        return _apply(f.src.text[a:b], [(x - a, y - a, t) for x, y, t in edits if a <= x and y <= b])

    value = copy(*f.src.seg(f.final.value)) if f.final is not None and f.final.value is not None else None
    need.update(needed)
    if kind == "value":
        wrap = not isinstance(f.final.value, ATOMS) and not isinstance(par.get(call), (ast.Expr, ast.Assign, ast.Return, ast.keyword, ast.Call))
        return (*s.seg(call), f"({value})" if wrap else value), None
    body = []
    if f.stmts:
        a = f.src.starts[f.stmts[0].lineno - 1]
        b = min(f.src.starts[f.stmts[-1].end_lineno] - 1, len(f.src.text))
        for ln in copy(a, b).split("\n"):
            body.append(ind + ln[len(f.indent):] if ln.startswith(f.indent) else ln if ln.strip() else "")
    out = [ind + x for x in pre] + body
    if kind == "expr":
        if value and isinstance(f.final.value, ast.Call):
            out.append(ind + value)
    elif kind == "assign":
        out.append(ind + prefix + (value if value is not None else "None"))
    else:
        out.append(ind + ("return " + value if value is not None else "return None"))
    if not out:
        out = [ind + "pass"]
    a = s.starts[stmt.lineno - 1]
    b = min(s.starts[stmt.end_lineno] - 1, len(s.text))
    return (a, b, "\n".join(out)), None


def _import_edit(s, lines):
    """One edit adding import lines after the module's last top-level import (or its docstring)."""
    if not lines:
        return []
    after = None
    for n in s.tree.body:
        if isinstance(n, (ast.Import, ast.ImportFrom)):
            after = n.end_lineno
        elif after is None and isinstance(n, ast.Expr) and isinstance(n.value, ast.Constant) and isinstance(n.value.value, str):
            after = n.end_lineno
        else:
            break
    at = 0 if after is None else min(s.starts[after], len(s.text))
    text = "\n".join(sorted(set(lines))) + "\n"
    if at and not s.text[:at].endswith("\n"):
        text = "\n" + text
    if at == 0 and s.text.strip() and not s.text.startswith("\n"):
        text += "\n"  # a blank line between new imports at the top and the code
    return [(at, at, text)]


def _remove_def(s, fn, par):
    """Removes the def and the blank lines above it, so the code around keeps its spacing."""
    first = fn.lineno - 1
    while first > 0 and not s.lines[first - 1].strip() and fn.lineno - 1 - first < 2:
        first -= 1
    end = fn.end_lineno
    if first == fn.lineno - 1:  # nothing blank above (top of the file or block): take the blank lines below
        while end < len(s.lines) - 1 and not s.lines[end].strip() and end - fn.end_lineno < 2:
            end += 1
    b = min(s.starts[end], len(s.text))
    owner = par.get(fn)
    if isinstance(owner, ast.ClassDef) and len(owner.body) == 1:
        line = s.lines[fn.lineno - 1]
        return [(s.starts[fn.lineno - 1], b, line[: len(line) - len(line.lstrip())] + "pass\n")]
    return [(s.starts[first], b, "")]


def _remove_import(s, stmt, name):
    keep = [a for a in stmt.names if a.name != name]
    a, b = s.seg(stmt)
    if keep:
        names = ", ".join(x.name + (f" as {x.asname}" if x.asname else "") for x in keep)
        return [(a, b, f"from {'.' * stmt.level}{stmt.module or ''} import {names}")]
    return [(s.starts[stmt.lineno - 1], min(s.starts[stmt.end_lineno], len(s.text)), "")]


def _function_at(script, p):
    try:
        defs = script.goto(p["line"], p["column"], follow_imports=True)
    except Exception:
        return None
    return next((d for d in defs if d.type == "function" and d.module_path and str(d.module_path).endswith(".py")), None)


def target(script, p):
    """{"kind": "function", "name", "atCall"} when the caret is on a function or a call of it, else {"kind": "variable"}."""
    d = _function_at(script, p)
    if d is None:
        return {"kind": "variable"}
    on_def = os.path.abspath(str(d.module_path)) == os.path.abspath(p.get("path") or "") and d.line == p["line"]
    return {"kind": "function", "name": d.name, "atCall": not on_def}


def inline(script, project, p):
    """Inlines the function at the caret: every call (p["mode"] == "all") or the one at the caret ("this")."""
    d = _function_at(script, p)
    if d is None:
        raise RefactorError("Put the caret on a function or on a call of it")
    path = os.path.abspath(str(d.module_path))
    src = _Src(_read(path, p))
    fn = next((n for n in ast.walk(src.tree) if isinstance(n, FUNCS) and n.name == d.name and n.lineno == d.line), None)
    if fn is None:
        raise RefactorError(f"Could not find {d.name}() in {os.path.basename(path)}")
    par = _parents(src.tree)
    method = isinstance(par.get(fn), ast.ClassDef)
    if method and not fn.args.args:
        raise RefactorError(f"{fn.name}() has no self parameter")
    f = _Function(path, src, fn, method)
    root = p.get("root")
    ref_script = jedi.Script(src.text, path=path, project=project)
    name_line, name_col = src.line_col(_def_tokens(src, fn)[0])
    # every reference but the def itself (an import of the function counts as a "definition" for jedi)
    refs = [r for r in ref_script.get_references(name_line, name_col, scope="project")
            if not ((os.path.abspath(str(r.module_path)) if r.module_path else path) == path and r.line == name_line and r.column == name_col)]
    only = None
    if p.get("mode") == "this":
        here = os.path.abspath(p.get("path") or "")
        r = next((r for r in refs if r.module_path and os.path.abspath(str(r.module_path)) == here and r.line == p["line"]
                  and r.column <= p["column"] <= r.column + len(fn.name)), None)
        if r is None:
            raise RefactorError("Put the caret on the call to inline")
        only = (here, r.line, r.column)

    by_file = {}
    for r in refs:
        by_file.setdefault(os.path.abspath(str(r.module_path)) if r.module_path else path, []).append(r)
    files, skipped, inlined, other_refs, import_refs = {}, [], 0, 0, []
    for fpath, frefs in by_file.items():
        same = fpath == path
        try:
            s = src if same else _Src(_read(fpath, p))
        except (OSError, SyntaxError, UnicodeDecodeError) as e:
            skipped.append({"path": fpath, "line": 0, "reason": f"could not read the file ({e})"})
            continue
        spar = par if same else _parents(s.tree)
        offs = {s.char_off(r.line, r.column): r for r in frefs}
        calls, seen = [], set()
        for n in ast.walk(s.tree):
            if not isinstance(n, ast.Call):
                continue
            fx = n.func
            if isinstance(fx, ast.Name):
                o, bound = s.off(fx.lineno, fx.col_offset), False
            elif isinstance(fx, ast.Attribute):
                o, bound = s.off(fx.end_lineno, fx.end_col_offset) - len(fx.attr), method
            else:
                continue
            if o in offs:
                calls.append((n, bound, offs[o]))
                seen.add(o)
        for o, r in offs.items():
            if o in seen:
                continue
            stmt = next((n for n in ast.walk(s.tree) if isinstance(n, ast.ImportFrom) and n.lineno <= r.line <= n.end_lineno), None)
            if stmt is not None:
                import_refs.append((fpath, s, stmt))
            else:
                other_refs += 1
        edits, need = [], {}
        for call, bound, r in sorted(calls, key=lambda c: s.seg(c[0])[0], reverse=True):
            if only and (fpath, r.line, r.column) != only:
                continue
            ca, cb = s.seg(call)
            if any(e[0] < cb and ca < e[1] for e in edits):
                skipped.append({"path": fpath, "line": call.lineno, "reason": "is nested in another inlined call"})
                continue
            edit, reason = _inline_call(f, s, call, spar, bound, root, same, need)
            if reason:
                skipped.append({"path": fpath, "line": call.lineno, "reason": reason})
                continue
            edits.append(edit)
            inlined += 1
        if not same:
            edits += _import_edit(s, list(need.values()))
        if edits:
            files[fpath] = (s, edits)
    removed = p.get("mode") != "this" and not skipped and not other_refs and inlined > 0
    if removed:
        s, edits = files.get(path, (src, []))
        files[path] = (s, edits + _remove_def(src, fn, par))
        for fpath, s, stmt in import_refs:
            s2, e2 = files.get(fpath, (s, []))
            files[fpath] = (s2, e2 + _remove_import(s2, stmt, fn.name))
    out = {}
    for fp, (s, e) in files.items():
        text = _apply(s.text, e)
        if text != s.text:
            out[fp] = text
    kept = ""
    if not removed and p.get("mode") != "this":
        kept = f"{fn.name}() is kept: " + ("some calls were not inlined" if skipped else f"{other_refs} reference(s) are not calls" if other_refs else "nothing was inlined")
    return {"files": out, "inlined": inlined, "skipped": skipped, "removed": removed, "kept": kept}
