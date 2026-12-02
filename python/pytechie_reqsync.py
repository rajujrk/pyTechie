"""Sync Python Requirements: rewrites a requirements file's version specifiers from the installed packages.

Runs in the *project* interpreter (standard library only, Python 3.8+):
    python pytechie_reqsync.py <requirements file> <==|>=|~=|none> <add imports 0|1> <project root>
Prints {"text", "updated", "missing", "added", "note"} as JSON; the IDE writes the file.
Option lines (-r, -e, --index-url), URLs, paths and comments are kept as they are.
"""
import ast
import json
import os
import re
import sys

try:
    from importlib import metadata
except ImportError:  # Python < 3.8
    metadata = None

REQ = re.compile(r"^(\s*)([A-Za-z0-9][A-Za-z0-9._-]*)(\[[^\]]*\])?\s*([^;#]*?)\s*(;[^#]*?)?\s*(#.*)?$")
SKIP_DIRS = {".git", ".venv", "venv", "env", "node_modules", "__pycache__", ".pytechie", "build", "dist", ".tox", ".nox", "site-packages"}


def norm(name):
    return re.sub(r"[-_.]+", "-", name).lower()


def installed():
    out = {}
    for d in metadata.distributions():
        name = d.metadata["Name"]
        if name:
            out[norm(name)] = (name, d.version)
    return out


def project_imports(root):
    """Top-level modules the project's own code imports (absolute imports only)."""
    mods, local = set(), set()
    for d, dirs, files in os.walk(root):
        dirs[:] = [x for x in dirs if x not in SKIP_DIRS and not x.startswith(".")]
        if d == root:
            local.update(x for x in dirs if os.path.exists(os.path.join(d, x, "__init__.py")))
        for f in files:
            if not f.endswith(".py"):
                continue
            if d == root:
                local.add(f[:-3])
            try:
                with open(os.path.join(d, f), encoding="utf-8") as fh:
                    tree = ast.parse(fh.read())
            except (OSError, SyntaxError, UnicodeDecodeError, ValueError):
                continue
            for n in ast.walk(tree):
                if isinstance(n, ast.Import):
                    mods.update(a.name.split(".")[0] for a in n.names)
                elif isinstance(n, ast.ImportFrom) and n.level == 0 and n.module:
                    mods.add(n.module.split(".")[0])
    stdlib = set(getattr(sys, "stdlib_module_names", ())) | set(sys.builtin_module_names)
    return sorted(mods - local - stdlib)


def sync(path, op, add, root):
    if metadata is None:
        raise SystemExit("Python 3.8 or later is needed to read the installed packages")
    have = installed()
    lines = open(path, encoding="utf-8").read().splitlines() if os.path.exists(path) else []
    spec = (lambda v: "") if op == "none" else (lambda v: f"{op}{v}")
    out, listed, updated, missing, added, note = [], set(), [], [], [], ""
    for line in lines:
        s = line.strip()
        m = REQ.match(line) if s and not s.startswith(("#", "-")) and "://" not in s and not s.startswith((".", "/")) else None
        if not m:
            out.append(line)
            continue
        indent, name, extras, _old, marker, comment = m.groups()
        key = norm(name)
        listed.add(key)
        if key not in have:
            missing.append(name)
            out.append(line)
            continue
        new = f"{indent}{name}{extras or ''}{spec(have[key][1])}"
        if marker:
            new += f"; {marker[1:].strip()}"
        if comment:
            new += f"  {comment}"
        if new != line:
            updated.append(name)
        out.append(new)
    if add:
        dists = getattr(metadata, "packages_distributions", None)
        if dists is None:
            note = "Adding imported packages needs Python 3.10 or later in the project interpreter"
        else:
            by_module = dists()
            for mod in project_imports(root):
                for dist in by_module.get(mod, []):
                    key = norm(dist)
                    if key in have and key not in listed:
                        listed.add(key)
                        added.append(have[key][0])
                        out.append(f"{have[key][0]}{spec(have[key][1])}")
    return {"text": "\n".join(out) + "\n", "updated": updated, "missing": missing, "added": added, "note": note}


if __name__ == "__main__":
    req, operator, add_imports, project_root = sys.argv[1:5]
    print(json.dumps(sync(req, operator, add_imports == "1", project_root)))
