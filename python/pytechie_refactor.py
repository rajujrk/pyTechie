"""Refactorings for the PyTechie helper.

Extract Variable / Extract Method / Inline come from jedi; Change Signature is built here from `ast`
(the definition and every call) and jedi's project-wide references. Nothing is written to disk:
each function returns the new text of every file it changed.

Positions: `ast` columns are UTF-8 byte offsets, jedi and tokenize columns are characters; `_Src`
converts both to offsets into the str so edits land in the right place on non-ASCII lines.
"""
import ast
import io
import os
import tokenize

try:
    import jedi
    from jedi.api.exceptions import RefactoringError
except ImportError:  # the helper reports the missing jedi itself
    jedi = None

    class RefactoringError(Exception):
        pass


class RefactorError(Exception):
    """A refactoring that cannot be done here; the message is shown to the user as is."""


FUNCS = (ast.FunctionDef, ast.AsyncFunctionDef)


def _changed(ref):
    return {str(path): c.get_new_code() for path, c in ref.get_changed_files().items()}


def extract_or_inline(script, p):
    kind = p["kind"]
    try:
        if kind == "inline":
            return _changed(script.inline(p["line"], p["column"]))
        fn = {"extract_variable": script.extract_variable, "extract_method": script.extract_function}[kind]
        return _changed(fn(p["line"], p["column"], new_name=p["new_name"],
                           until_line=p.get("until_line"), until_column=p.get("until_column")))
    except RefactoringError as e:
        raise RefactorError(str(e)) from None


class _Src:
    """A module's text plus its tree, with ast / jedi positions mapped to offsets into the text."""

    def __init__(self, text):
        self.text = text
        self.lines = text.split("\n")
        self.starts = [0]
        for line in self.lines:
            self.starts.append(self.starts[-1] + len(line) + 1)
        self.tree = ast.parse(text)

    def off(self, lineno, col_bytes):
        line = self.lines[lineno - 1]
        return self.starts[lineno - 1] + len(line.encode("utf-8")[:col_bytes].decode("utf-8", "replace"))

    def char_off(self, lineno, col):
        return self.starts[lineno - 1] + col

    def line_col(self, off):
        """1-based line, 0-based character column of an offset."""
        lo, hi = 0, len(self.starts) - 1
        while lo < hi:
            mid = (lo + hi + 1) // 2
            if self.starts[mid] <= off:
                lo = mid
            else:
                hi = mid - 1
        return lo + 1, off - self.starts[lo]

    def seg(self, node):
        return self.off(node.lineno, node.col_offset), self.off(node.end_lineno, node.end_col_offset)

    def source(self, node):
        if node is None:
            return None
        a, b = self.seg(node)
        return self.text[a:b]


def expressions_at(p):
    """Expressions around the caret, innermost first, for Extract Variable without a selection."""
    try:
        src = _Src(p.get("source", ""))
    except SyntaxError:
        return []
    caret = src.char_off(p["line"], p["column"])
    found = {}
    for n in ast.walk(src.tree):
        if not isinstance(n, ast.expr) or isinstance(n, (ast.Starred, ast.Slice)):
            continue
        if isinstance(getattr(n, "ctx", None), (ast.Store, ast.Del)):
            continue
        a, b = src.seg(n)
        if a <= caret <= b and (a, b) not in found:
            found[(a, b)] = n
    out = []
    for (a, b) in sorted(found, key=lambda k: k[1] - k[0]):
        text = src.text[a:b]
        sl, sc = src.line_col(a)
        el, ec = src.line_col(b)
        out.append({"text": text if len(text) <= 80 else text[:77] + "…", "line": sl, "column": sc, "endLine": el, "endColumn": ec})
        if len(out) == 6 or "\n" in text:
            break
    return out


def _parents(tree):
    par = {}
    for n in ast.walk(tree):
        for c in ast.iter_child_nodes(n):
            par[c] = n
    return par


def _is_method(fn, par):
    return isinstance(par.get(fn), ast.ClassDef) and not any(
        isinstance(d, ast.Name) and d.id == "staticmethod" for d in fn.decorator_list)


def _def_tokens(src, fn):
    """(name offset, '(' offset, offset after ')') of a def header, from the tokenizer."""
    name_off = lp = None
    depth = 0
    for t in tokenize.generate_tokens(io.StringIO(src.text).readline):
        if t.start[0] < fn.lineno:
            continue
        if name_off is None:
            if t.type == tokenize.NAME and t.string == fn.name:
                name_off = src.char_off(*t.start)
            continue
        if t.type == tokenize.OP and t.string == "(":
            if depth == 0:
                lp = src.char_off(*t.start)
            depth += 1
        elif t.type == tokenize.OP and t.string == ")":
            depth -= 1
            if depth == 0:
                return name_off, lp, src.char_off(*t.end)
    raise RefactorError(f"Could not read the parameter list of {fn.name}()")


def _same(a, b):
    return bool(a and b) and os.path.normcase(os.path.abspath(a)) == os.path.normcase(os.path.abspath(b))


def _read(path, p):
    if _same(path, p.get("path")):
        return p.get("source", "")
    with open(path, encoding="utf-8") as f:
        return f.read()


def _locate(script, p):
    """(path, _Src, FunctionDef, constructor class or None) for the function at the caret: the
    function (or the class, for its __init__) under the caret, else the def that encloses it."""
    path, src, fn, cls = _find(script, p)
    if cls is None and fn.name == "__init__":
        owner = _parents(src.tree).get(fn)
        cls = owner if isinstance(owner, ast.ClassDef) else None
    return path, src, fn, cls


def _find(script, p):
    target = None
    try:
        defs = script.goto(p["line"], p["column"], follow_imports=True)
    except Exception:
        defs = []
    for d in defs:
        if d.type in ("function", "class") and d.module_path and str(d.module_path).endswith(".py"):
            target = d
            break
    if target is not None:
        path = str(target.module_path)
        src = _Src(_read(path, p))
        if target.type == "function":
            fn = next((n for n in ast.walk(src.tree) if isinstance(n, FUNCS) and n.name == target.name and n.lineno == target.line), None)
            if fn is not None:
                return path, src, fn, None
        else:
            cls = next((n for n in ast.walk(src.tree) if isinstance(n, ast.ClassDef) and n.name == target.name and n.lineno == target.line), None)
            init = next((m for m in cls.body if isinstance(m, FUNCS) and m.name == "__init__"), None) if cls else None
            if init is None:
                raise RefactorError(f"{target.name} has no __init__ of its own to change")
            return path, src, init, cls
    src = _Src(p.get("source", ""))
    best = None
    for n in ast.walk(src.tree):
        if isinstance(n, FUNCS) and n.lineno <= p["line"] <= n.end_lineno and (best is None or n.lineno >= best.lineno):
            best = n
    if best is None:
        raise RefactorError("Put the caret on a function, on a call of it, or inside its body")
    return p.get("path"), src, best, None


def _params(src, fn):
    a = fn.args
    positional = a.posonlyargs + a.args
    defaults = [None] * (len(positional) - len(a.defaults)) + list(a.defaults)
    out = []
    for i, arg in enumerate(positional):
        out.append((arg, "posonly" if i < len(a.posonlyargs) else "normal", defaults[i]))
    if a.vararg:
        out.append((a.vararg, "varargs", None))
    out += [(arg, "kwonly", d) for arg, d in zip(a.kwonlyargs, a.kw_defaults)]
    if a.kwarg:
        out.append((a.kwarg, "varkw", None))
    return [{"name": arg.arg, "kind": kind, "default": src.source(d), "annotation": src.source(arg.annotation)} for arg, kind, d in out]


def signature(script, p):
    """The function at the caret, for the Change Signature dialog."""
    path, src, fn, cls = _locate(script, p)
    params = _params(src, fn)
    method = (_is_method(fn, _parents(src.tree)) or cls is not None) and bool(params)
    return {"name": fn.name, "path": path, "line": fn.lineno, "className": cls.name if cls else None,
            "self": params[0] if method else None, "params": params[1:] if method else params}


def _render(params):
    has_varargs = any(q["kind"] == "varargs" for q in params)
    out = []
    for i, q in enumerate(params):
        k = q["kind"]
        if k == "kwonly" and not has_varargs and (i == 0 or params[i - 1]["kind"] != "kwonly"):
            out.append("*")
        ann, d = q.get("annotation") or "", q.get("default") or ""
        piece = {"varargs": "*", "varkw": "**"}.get(k, "") + q["name"] + (f": {ann}" if ann else "")
        if d and k not in ("varargs", "varkw"):
            piece += (" = " if ann else "=") + d
        out.append(piece)
        if k == "posonly" and (i + 1 == len(params) or params[i + 1]["kind"] != "posonly"):
            out.append("/")
    return ", ".join(out)


KIND_ORDER = {"posonly": 0, "normal": 1, "varargs": 2, "kwonly": 3, "varkw": 4}


def _validate(name, params):
    if not name.isidentifier():
        raise RefactorError(f'"{name}" is not a valid function name')
    ranks = [KIND_ORDER[q["kind"]] for q in params]
    if ranks != sorted(ranks):
        raise RefactorError("Parameters must go in this order: positional-only, positional, *args, keyword-only, **kwargs")
    if ranks.count(2) > 1 or ranks.count(4) > 1:
        raise RefactorError("A function takes at most one *args and one **kwargs")
    seen = set()
    for q in params:
        if not q["name"].isidentifier():
            raise RefactorError(f'"{q["name"]}" is not a valid parameter name')
        if q["name"] in seen:
            raise RefactorError(f'Parameter "{q["name"]}" appears twice')
        seen.add(q["name"])
        if not q.get("old") and not q.get("default") and not q.get("callValue") and q["kind"] not in ("varargs", "varkw"):
            raise RefactorError(f'New parameter "{q["name"]}" needs a default value or a value for existing calls')
    rendered = _render(params)
    try:
        ast.parse(f"def _f({rendered}):\n    pass\n")
    except SyntaxError as e:
        raise RefactorError(f"The new signature is not valid Python: ({rendered}) — {e.msg}") from None
    return rendered


def _apply(text, edits):
    edits = sorted(edits, key=lambda e: e[0], reverse=True)
    for i in range(1, len(edits)):
        if edits[i][1] > edits[i - 1][0]:
            raise RefactorError("Overlapping changes; nothing was changed")
    for a, b, t in edits:
        text = text[:a] + t + text[b:]
    return text


def _rewrite_call(src, call, old, new, old_defaults, edits):
    """(new '(...)' text or None, reason it was left alone or None) for one call. Edits already
    made inside its arguments (nested calls, renames) are folded into the new text."""
    if any(isinstance(x, ast.Starred) for x in call.args) or any(k.arg is None for k in call.keywords):
        return None, "unpacks *args / **kwargs"
    consumed = []

    def seg(node):
        a, b = src.seg(node)
        inner = sorted((e for e in edits if a <= e[0] and e[1] <= b), key=lambda e: e[0], reverse=True)
        t = src.text[a:b]
        for e in inner:
            t = t[: e[0] - a] + e[2] + t[e[1] - a:]
        consumed.extend(inner)
        return t

    old_pos = [q["name"] for q in old if q["kind"] in ("posonly", "normal")]
    old_named = {q["name"] for q in old if q["kind"] not in ("varargs", "varkw")}
    provided, extra_pos, extra_kw = {}, [], []
    for i, x in enumerate(call.args):
        if i < len(old_pos):
            provided[old_pos[i]] = (seg(x), False)
        else:
            extra_pos.append(seg(x))
    for k in call.keywords:
        if k.arg in old_named:
            provided[k.arg] = (seg(k.value), True)
        else:
            extra_kw.append(f"{k.arg}={seg(k.value)}")
    original = [seg(x) for x in call.args] + [f"{k.arg}={seg(k.value)}" for k in call.keywords]
    if extra_pos and not any(q["kind"] == "varargs" for q in new):
        return None, "passes extra positional arguments the new signature cannot take"
    if extra_kw and not any(q["kind"] == "varkw" for q in new):
        return None, "passes keyword arguments the new signature cannot take"
    out, kw_mode = [], False
    for q in new:
        k = q["kind"]
        if k == "varargs":
            if extra_pos and kw_mode:
                return None, "would need positional arguments after keyword ones"
            out += extra_pos
            continue
        if k == "varkw":
            out += extra_kw
            continue
        if q.get("old") in provided:
            text, as_kw = provided[q["old"]]
        elif q.get("default"):
            kw_mode = kw_mode or k != "kwonly"  # later positional arguments must be named now
            continue
        else:
            text = q.get("callValue") or old_defaults.get(q.get("old"))
            if not text:
                return None, f"has no value for '{q['name']}'"
            as_kw = False
        if k == "kwonly" or as_kw or kw_mode:
            if k == "posonly":
                return None, f"cannot pass positional-only '{q['name']}' by keyword"
            out.append(f"{q['name']}={text}")
            kw_mode = True
        else:
            out.append(text)
    if out == original:
        return None, None  # nothing to change at this call
    for e in consumed:
        if e in edits:
            edits.remove(e)
    return "(" + ", ".join(out) + ")", None


def _overrides(project, p, path, src, fn, old):
    """Methods overriding `fn` in subclasses across the project: (those with the same parameters as
    `fn` has now, names of those with different ones, which are left alone)."""
    owner = _parents(src.tree).get(fn)
    if not path or not p.get("root") or not isinstance(owner, ast.ClassDef):
        return [], []
    from pytechie_hierarchy import _subs  # imported here: pytechie_hierarchy imports this module
    found, different, stack = [], [], list(_subs(p["root"], path, owner.lineno, owner.name, project, p, 0, {(path, owner.lineno)}))
    want = [(q["name"], q["kind"]) for q in old]
    while stack:
        node = stack.pop()
        stack.extend(node.get("children", []))
        try:
            s = _Src(_read(node["path"], p))
        except (OSError, SyntaxError, UnicodeDecodeError):
            continue
        sub = next((n for n in ast.walk(s.tree) if isinstance(n, ast.ClassDef) and n.lineno == node["line"]), None)
        m = next((n for n in sub.body if isinstance(n, FUNCS) and n.name == fn.name), None) if sub else None
        if m is None:
            continue
        if [(q["name"], q["kind"]) for q in _params(s, m)[1:]] == want:
            found.append((node["path"], s, m))
        else:
            different.append(f"{sub.name}.{m.name}")
    return found, different


def change_signature(script, project, p):
    """Rewrites the function at the caret to p["params"] (and p["name"]) and updates its calls; for a
    method, the overriding methods in subclasses that take the same parameters follow too.

    p["params"]: [{name, old (current name, or None for a new parameter), kind, default, annotation,
    callValue (what existing calls pass for a new parameter)}]; self / cls are not included."""
    path, src, fn, cls = _locate(script, p)
    old_all = _params(src, fn)
    method = (_is_method(fn, _parents(src.tree)) or cls is not None) and bool(old_all)
    self_param = old_all[0] if method else None
    old = old_all[1:] if method else old_all
    new = [dict(q) for q in p["params"]]
    new_name = (p.get("name") or fn.name).strip()
    if cls is not None or fn.name.startswith("__"):
        new_name = fn.name  # constructors and dunder methods keep their name
    rename = new_name != fn.name
    lead = []
    if self_param:
        lead = [dict(self_param, old=self_param["name"], kind="posonly" if any(q["kind"] == "posonly" for q in new) else self_param["kind"])]
    rendered = _validate(new_name, lead + new)
    old_defaults = {q["name"]: q["default"] for q in old if q.get("default")}

    targets = [(path, src, fn)]
    overrides, different = ([], [])
    if method and cls is None and not fn.name.startswith("__"):
        overrides, different = _overrides(project, p, path, src, fn, old)
        targets += overrides
    sources = {}  # path -> _Src, one per file across all targets
    for tpath, tsrc, _ in targets:
        sources.setdefault(tpath, tsrc)
    state = {}  # path -> {"edits": [...], "offs": set of reference offsets}

    def file_state(fpath):
        if fpath not in sources:
            sources[fpath] = _Src(_read(fpath, p))
        return state.setdefault(fpath, {"edits": [], "offs": set()})

    skipped = []
    for tpath, tsrc, tfn in targets:
        name_off, lp, rp = _def_tokens(tsrc, tfn)
        if cls is not None and tfn is fn:
            line = tsrc.lines[cls.lineno - 1]
            ref_line, ref_col = cls.lineno, line.index(cls.name, line.index("class") + 5)
        else:
            ref_line, ref_col = tsrc.line_col(name_off)
        ref_script = jedi.Script(tsrc.text, path=tpath, project=project) if tpath else script
        st = file_state(tpath)
        # the new header, and renamed parameters followed inside the body
        st["edits"].append((lp, rp, f"({rendered})"))
        body_start, body_end = rp, tsrc.off(tfn.end_lineno, tfn.end_col_offset)
        a = tfn.args
        arg_nodes = {x.arg: x for x in a.posonlyargs + a.args + a.kwonlyargs + [v for v in (a.vararg, a.kwarg) if v]}
        for q in new:
            was = q.get("old")
            if was and was != q["name"] and was in arg_nodes:
                line, col = tsrc.line_col(tsrc.off(arg_nodes[was].lineno, arg_nodes[was].col_offset))
                for r in ref_script.get_references(line, col, scope="file"):
                    o = tsrc.char_off(r.line, r.column)
                    if body_start <= o < body_end and tsrc.text[o:o + len(was)] == was:
                        st["edits"].append((o, o + len(was), q["name"]))
        if rename:
            st["offs"].add(name_off)
        for r in ref_script.get_references(ref_line, ref_col, scope="project" if tpath else "file"):
            rpath = str(r.module_path) if r.module_path else tpath
            if not (rpath == tpath or (rpath and rpath.endswith(".py"))):
                continue
            try:
                fs = file_state(rpath)
            except (OSError, SyntaxError, UnicodeDecodeError) as e:
                skipped.append({"path": rpath, "line": 0, "reason": f"could not read the file ({e})"})
                continue
            fs["offs"].add(sources[rpath].char_off(r.line, r.column))

    files, updated = {}, 0
    for fpath, st in state.items():
        s = sources[fpath]
        edits = list(st["edits"])
        offs = st["offs"]
        if rename:
            edits += [(o, o + len(fn.name), new_name) for o in offs if s.text[o:o + len(fn.name)] == fn.name and not any(e[0] <= o < e[1] for e in st["edits"])]
        calls = []
        for n in ast.walk(s.tree):
            if not isinstance(n, ast.Call):
                continue
            f = n.func
            if isinstance(f, ast.Name):
                o, bound = s.off(f.lineno, f.col_offset), cls is not None
            elif isinstance(f, ast.Attribute):
                o, bound = s.off(f.end_lineno, f.end_col_offset) - len(f.attr), method
            else:
                continue
            if o in offs:
                calls.append((n, bound))
        calls.sort(key=lambda c: s.seg(c[0])[0], reverse=True)  # inner calls first
        for call, bound in calls:
            explicit_self = method and not bound
            o_list = ([self_param] if explicit_self else []) + old
            n_list = ([dict(self_param, old=self_param["name"])] if explicit_self else []) + new
            text, reason = _rewrite_call(s, call, o_list, n_list, old_defaults, edits)
            if reason:
                skipped.append({"path": fpath, "line": call.lineno, "reason": reason})
            if text is None:
                continue
            open_paren = s.text.index("(", s.off(call.func.end_lineno, call.func.end_col_offset))
            edits.append((open_paren, s.off(call.end_lineno, call.end_col_offset), text))
            updated += 1
        new_text = _apply(s.text, edits) if edits else s.text
        if new_text != s.text:
            files[fpath or ""] = new_text
    return {"files": files, "skipped": skipped, "calls": updated,
            "overrides": [f"{_parents(s.tree).get(m).name}.{m.name}" for _, s, m in overrides], "differentOverrides": different}
