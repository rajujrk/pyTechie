"""BDD: the Python step definitions of Gherkin feature files (behave and pytest-bdd), read with `ast`.

steps()       — every step definition: its keyword, its text, the text as a regular expression, where it is.
create_step() — a step definition stub for an undefined step, in the file the framework reads steps from.
"""
import ast
import os
import re

SKIP = {".git", ".venv", "venv", "env", "__pycache__", "node_modules", ".tox", "build", "dist", ".pytechie",
        ".mypy_cache", ".ruff_cache", ".pytest_cache", "site-packages"}
KEYWORDS = ("given", "when", "then", "step")
# parse / cfparse format types (https://github.com/r1chardj0n3s/parse) as regular expressions
PARSE_TYPES = {"d": r"-?\d+", "n": r"-?[\d,]+", "f": r"-?\d*\.\d+", "F": r"-?\d*\.\d+", "w": r"\w+", "W": r"\W+",
               "S": r"\S+", "s": r"\s+", "D": r"\D+", "l": r"[a-z]+", "u": r"[A-Z]+"}


def _files(root):
    for folder, dirs, files in os.walk(root):
        dirs[:] = sorted(d for d in dirs if d not in SKIP and not d.startswith("."))
        yield from (os.path.join(folder, f) for f in sorted(files) if f.endswith(".py"))


def parse_pattern(text):
    """A parse-format step text ("the cart has {count:d} items") as a regular expression."""
    out, i = "", 0
    for m in re.finditer(r"\{\{|\}\}|\{([^{}]*)\}", text):
        out += re.escape(text[i:m.start()])
        if m.group(0) in ("{{", "}}"):
            out += re.escape(m.group(0)[0])
        else:
            spec = m.group(1).split(":", 1)[1] if ":" in m.group(1) else ""
            out += f"({PARSE_TYPES.get(spec.strip('+*?'), '.+?')})"
        i = m.end()
    return out + re.escape(text[i:])


def _framework(tree):
    for n in ast.walk(tree):
        if isinstance(n, (ast.Import, ast.ImportFrom)):
            names = [n.module or ""] if isinstance(n, ast.ImportFrom) else [a.name for a in n.names]
            if any(x == "behave" or x.startswith("behave.") for x in names):
                return "behave"
            if any(x == "pytest_bdd" or x.startswith("pytest_bdd.") for x in names):
                return "pytest-bdd"
    return None


def _step_text(arg, matcher):
    """(text, kind) of a decorator's first argument: a string, or parsers.parse / cfparse / re("...")."""
    if isinstance(arg, ast.Constant) and isinstance(arg.value, str):
        return arg.value, matcher
    if isinstance(arg, ast.Call) and arg.args and isinstance(arg.args[0], ast.Constant) and isinstance(arg.args[0].value, str):
        kind = ast.unparse(arg.func).split(".")[-1]
        if kind in ("parse", "cfparse", "re"):
            return arg.args[0].value, kind
    return None, None


def steps(p):
    """{steps: [{keyword, text, pattern, kind, framework, path, line, function}], bindings: [{test, feature, line}],
    framework}"""
    root = p.get("root") or ""
    out, bindings, seen = [], [], set()
    for path in _files(root):
        try:
            with open(path, encoding="utf-8") as f:
                tree = ast.parse(f.read())
        except (OSError, SyntaxError, UnicodeDecodeError, ValueError):
            continue
        fw = _framework(tree)
        if fw is None:
            continue
        seen.add(fw)
        for node in ast.walk(tree):
            if isinstance(node, ast.Call) and ast.unparse(node.func).split(".")[-1] == "scenarios":
                for a in node.args:
                    if isinstance(a, ast.Constant) and isinstance(a.value, str):
                        bindings.append({"test": path, "feature": os.path.normpath(os.path.join(os.path.dirname(path), a.value)), "line": node.lineno})
        matcher = "parse" if fw == "behave" else "exact"
        for node in tree.body:  # in file order: behave's use_step_matcher("re") applies to the definitions after it
            if isinstance(node, ast.Expr) and isinstance(node.value, ast.Call) and ast.unparse(node.value.func).endswith("use_step_matcher") \
                    and node.value.args and isinstance(node.value.args[0], ast.Constant):
                matcher = {"re": "re", "parse": "parse", "cfparse": "cfparse"}.get(node.value.args[0].value, matcher)
            if not isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
                continue
            for dec in node.decorator_list:
                if not (isinstance(dec, ast.Call) and dec.args):
                    continue
                keyword = ast.unparse(dec.func).split(".")[-1].lower()
                if keyword not in KEYWORDS:
                    continue
                text, kind = _step_text(dec.args[0], matcher)
                if text is None:
                    continue
                pattern = text if kind == "re" else re.escape(text) if kind == "exact" else parse_pattern(text)
                out.append({"keyword": keyword, "text": text, "pattern": pattern, "kind": kind, "framework": fw,
                            "path": path, "line": node.lineno, "function": node.name})
    framework = "behave" if "behave" in seen else "pytest-bdd" if "pytest-bdd" in seen else None
    if framework is None and os.path.isdir(os.path.join(root, "features", "steps")):
        framework = "behave"
    return {"steps": out, "bindings": bindings, "framework": framework}


def _import(text, module, names):
    """`text` with `from module import <names>` (an existing import of the module extended)."""
    m = re.search(rf"^from {re.escape(module)} import ([^\n(#]+?)\s*$", text, re.M)
    if m:
        have = [x.strip() for x in m.group(1).split(",")]
        add = [n for n in names if n not in have]
        return text if not add else text[:m.end(1)] + "".join(f", {n}" for n in add) + text[m.end(1):]
    return f"from {module} import {', '.join(names)}\n" + ("\n\n" + text.lstrip("\n") if text.strip() else "")


def _stub_text(text):
    """The step text for the decorator: numbers and "quoted" values become parameters (parse format)."""
    params = []

    def param(prefix, fmt):
        def sub(_m):
            params.append(f"{prefix}{len(params) + 1}" if params else prefix)
            return fmt % params[-1]
        return sub

    body = text.replace("{", "{{").replace("}", "}}")
    body = re.sub(r'"[^"]*"', param("text", '"{%s}"'), body)
    body = re.sub(r"(?<![\w.{])-?\d+(?![\w.}])", param("number", "{%s:d}"), body)
    return (body, params) if params else (text, [])


def _steps_file(root, feature):
    """behave reads steps from the steps folder of the features folder (the first .py there, or steps.py)."""
    base = os.path.dirname(feature) if feature else os.path.join(root, "features")
    while base.startswith(root) and base != root and not os.path.isdir(os.path.join(base, "steps")) and os.path.basename(base) != "features":
        base = os.path.dirname(base)
    folder = os.path.join(base, "steps")
    existing = sorted(f for f in os.listdir(folder) if f.endswith(".py")) if os.path.isdir(folder) else []
    return os.path.join(folder, existing[0] if existing else "steps.py")


def create_step(p):
    """{path, text, line}: the steps file with a stub for `keyword text` added (a new file when there is none)."""
    root, fw = p.get("root") or "", p.get("framework") or "behave"
    keyword = p["keyword"].lower() if p["keyword"].lower() in ("given", "when", "then") else "given"
    text, feature = p["text"].strip(), p.get("feature") or ""
    if fw == "pytest-bdd":
        bound = [b["test"] for b in steps({"root": root})["bindings"] if b["feature"] == os.path.normpath(feature)]
        path = bound[0] if bound else os.path.join(os.path.dirname(feature) or root, "conftest.py")
    else:
        path = _steps_file(root, feature)
    try:
        with open(path, encoding="utf-8") as f:
            current = f.read()
    except FileNotFoundError:
        current = ""
    pattern, params = _stub_text(text)
    if fw == "pytest-bdd":
        new = _import(current, "pytest_bdd", [keyword] + (["parsers"] if params else []))
        deco = f"@{keyword}(parsers.parse({pattern!r}))" if params else f"@{keyword}({pattern!r})"
        signature = f"_({', '.join(params)})"
    else:
        new = _import(current, "behave", [keyword])
        deco = f"@{keyword}({pattern!r})"
        signature = f"step_impl({', '.join(['context'] + params)})"
    stub = f"{deco}\ndef {signature}:\n    raise NotImplementedError({(keyword.capitalize() + ' ' + text)!r})\n"
    new = new.rstrip("\n") + "\n\n\n" + stub
    return {"path": path, "text": new, "line": new.count("\n", 0, new.rindex(deco)) + 1}
