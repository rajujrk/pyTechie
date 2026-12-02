"""Move: top-level functions, classes and variables to another module (existing or new).

The moved code takes the imports it needs along; what it used from its old module is imported
from there. The old module imports the moved names back when it still uses them. Elsewhere,
`from old import name` becomes `from new import name`, and `old.name` becomes `new.name`.
"""
import ast
import builtins
import os
from types import SimpleNamespace

from pytechie_inline import _bound_names, _import_edit, _import_lines, _module_name
from pytechie_refactor import RefactorError, _apply, _read, _Src

try:
    import jedi
except ImportError:
    jedi = None

BUILTINS = set(dir(builtins))
DEFS = (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)


def _top_symbols(tree):
    out = {}
    for n in tree.body:
        if isinstance(n, DEFS):
            out[n.name] = n
        elif isinstance(n, (ast.Assign, ast.AnnAssign)):
            targets = n.targets if isinstance(n, ast.Assign) else [n.target]
            if len(targets) == 1 and isinstance(targets[0], ast.Name):
                out[targets[0].id] = n
    return out


def _first_line(s, n):
    """0-based first line of a top-level statement: its decorators and the comment lines just above."""
    first = (n.decorator_list[0].lineno if getattr(n, "decorator_list", None) else n.lineno) - 1
    while first > 0 and s.lines[first - 1].lstrip().startswith("#"):
        first -= 1
    return first


def info(p):
    src = _Src(p.get("source", ""))
    syms = _top_symbols(src.tree)
    at = next((k for k, n in syms.items() if _first_line(src, n) + 1 <= p["line"] <= n.end_lineno), None)
    kind = lambda n: "class" if isinstance(n, ast.ClassDef) else "function" if isinstance(n, DEFS) else "variable"  # noqa: E731
    return {"symbols": [{"name": k, "kind": kind(n), "line": n.lineno} for k, n in syms.items()], "selected": at}


def _removal(s, n):
    """An edit removing a top-level statement and the blank lines above it (below at the top of a file)."""
    first = _first_line(s, n)
    start = first
    while start > 0 and not s.lines[start - 1].strip() and first - start < 2:
        start -= 1
    end = n.end_lineno
    if start == first:
        while end < len(s.lines) - 1 and not s.lines[end].strip() and end - n.end_lineno < 2:
            end += 1
    return (s.starts[start], min(s.starts[end], len(s.text)), "")


def _free_names(nodes, moved):
    bound = set(moved)
    for n in nodes:
        bound |= _bound_names(ast.walk(n))
        for x in ast.walk(n):
            if isinstance(x, ast.arg):
                bound.add(x.arg)
    loads = {x.id for n in nodes for x in ast.walk(n) if isinstance(x, ast.Name) and isinstance(x.ctx, ast.Load)}
    return sorted(loads - bound - BUILTINS)


def _rewrite_from_imports(s, stmts, moved, newmod, self_module):
    """Edits taking the moved names out of `from old import ...` statements, and the new import lines."""
    edits, lines = [], []
    for stmt in stmts:
        keep = [a for a in stmt.names if a.name not in moved]
        gone = [a for a in stmt.names if a.name in moved]
        if not gone:
            continue
        a, b = s.seg(stmt)
        if keep:
            names = ", ".join(x.name + (f" as {x.asname}" if x.asname else "") for x in keep)
            edits.append((a, b, f"from {'.' * stmt.level}{stmt.module or ''} import {names}"))
        else:
            edits.append((s.starts[stmt.lineno - 1], min(s.starts[stmt.end_lineno], len(s.text)), ""))
        if not self_module:
            lines += [f"from {newmod} import {x.name}" + (f" as {x.asname}" if x.asname else "") for x in gone]
    return edits, lines


def move(script, project, p):
    """Moves p["names"] from the module at p["path"] to the module p["target"]: {"files", "created", "note"}."""
    root, path, target = p.get("root"), os.path.abspath(p.get("path") or ""), os.path.abspath(p.get("target") or "")
    if not p.get("path"):
        raise RefactorError("Save the file in the project first")
    if not target.endswith(".py"):
        raise RefactorError("The destination must be a .py file")
    if target == path:
        raise RefactorError("That is the module the code is in already")
    if not os.path.isdir(os.path.dirname(target)):
        raise RefactorError(f"The folder {os.path.dirname(target)} does not exist")
    oldmod, newmod = _module_name(path, root), _module_name(target, root)
    if not oldmod or not newmod:
        raise RefactorError("Both modules must be inside the project")
    src = _Src(p["source"])
    syms = _top_symbols(src.tree)
    names = [n for n in p.get("names") or [] if n in syms]
    if not names:
        raise RefactorError("Choose what to move")
    nodes = sorted((syms[n] for n in names), key=lambda n: n.lineno)
    created = not os.path.exists(target)
    dest = _Src("" if created else _read(target, p))
    dest_syms = _top_symbols(dest.tree)
    clash = [n for n in names if n in dest_syms]
    if clash:
        raise RefactorError(f"{os.path.basename(target)} already has {', '.join(clash)}")

    # what the moved code needs from its old module
    origin = _import_lines(SimpleNamespace(path=path, src=src), root)
    old_top = _top_symbols(src.tree)
    need, note = [], ""
    for name in _free_names(nodes, names):
        if name in origin and not (name in old_top and name in names):
            line = origin[name]
            need.append(line)
            if line.startswith(f"from {oldmod} import"):
                note = f"{os.path.basename(target)} now imports from {os.path.basename(path)}; check for a circular import"
        else:
            raise RefactorError(f"'{name}' used by the moved code is not defined in {os.path.basename(path)}")
    dest_bound = _bound_names(dest.tree.body)
    need = [ln for ln in need if not (_bound_names(ast.parse(ln).body) & dest_bound)]  # already imported there

    # the old module: code out, the moved names imported back where they are still used
    removed = [_removal(src, n) for n in nodes]
    gone = [(a, b) for a, b, _ in removed]
    still = sorted({x.id for x in ast.walk(src.tree) if isinstance(x, ast.Name) and x.id in names and isinstance(x.ctx, ast.Load)
                    and not any(a <= src.seg(x)[0] < b for a, b in gone)})
    old_edits = list(removed)
    if still:
        old_edits += _import_edit(src, [f"from {newmod} import {n}" for n in still])
        if note:
            note = f"{os.path.basename(path)} and {os.path.basename(target)} now import each other: check for a circular import"

    # other modules
    files = {}
    refs = {}
    jscript = jedi.Script(src.text, path=path, project=project)
    for n in nodes:
        if isinstance(n, DEFS):
            text = src.lines[n.lineno - 1]
            line, col = n.lineno, text.index(n.name, text.index("class" if isinstance(n, ast.ClassDef) else "def") + 3)
        else:  # `name = ...` / `name: T = ...`
            line, col = src.line_col(src.off(n.lineno, n.col_offset))
        for r in jscript.get_references(line, col, scope="project"):
            rp = os.path.abspath(str(r.module_path)) if r.module_path else None
            if rp and rp != path and rp.endswith(".py"):
                refs.setdefault(rp, set()).add((r.line, r.column))
    dest_edits, dest_imports = [], list(need)
    for fpath, positions in refs.items():
        s = dest if fpath == target else _Src(_read(fpath, p))
        offs = {s.char_off(line, col) for line, col in positions}
        froms = [st for st in ast.walk(s.tree) if isinstance(st, ast.ImportFrom) and any(s.starts[st.lineno - 1] <= o <= s.seg(st)[1] for o in offs)]
        edits, lines = _rewrite_from_imports(s, froms, set(names), newmod, fpath == target)
        # old.name -> new.name
        for x in ast.walk(s.tree):
            if isinstance(x, ast.Attribute) and x.attr in names:
                at = s.off(x.end_lineno, x.end_col_offset) - len(x.attr)
                if at in offs and fpath == target:
                    edits.append((*s.seg(x), x.attr))  # old.name inside the new module: just name
                elif at in offs:
                    edits.append((*s.seg(x.value), newmod))
                    lines.append(f"import {newmod}")
        if fpath == target:
            dest_edits += edits
            continue
        edits += _import_edit(s, sorted(set(lines)))
        new_text = _apply(s.text, edits)
        if new_text != s.text:
            files[fpath] = new_text

    files[path] = _apply(src.text, old_edits)
    moved_text = "\n\n\n".join(src.text[src.starts[_first_line(src, n)]:min(src.starts[n.end_lineno], len(src.text))].rstrip() for n in nodes)
    body = _apply(dest.text, dest_edits)
    dest2 = _Src(body)
    body = _apply(body, _import_edit(dest2, sorted(set(dest_imports))))
    body = (body.rstrip() + "\n\n\n" if body.strip() else "") + moved_text + "\n"
    files[target] = body
    return {"files": files, "created": created, "note": note}
