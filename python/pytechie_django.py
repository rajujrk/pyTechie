"""Django support, read from the project's sources with `ast` (Django itself is not imported).

info()     — manage.py, the settings module, local apps with their models / views / admin
             registrations, the URL patterns (following include()) and the templates.
target()   — where a template name or a URL name under the caret leads.
complete() — template names, URL names, template tags and filters, in Python and in templates.
"""
import ast
import os
import re

from pytechie_refactor import RefactorError, _Src

MANAGE_SETTINGS = re.compile(r"""DJANGO_SETTINGS_MODULE["']\s*,\s*["']([\w.]+)["']""")
TEMPLATE_CALLS = re.compile(r"""\b(render|render_to_string|get_template|select_template|TemplateResponse)\s*\((?:[^()]|\([^()]*\))*?["']([^"']*)$|template_name\s*=\s*["']([^"']*)$""")
TEMPLATE_REFS = re.compile(r"""\{%\s*(url|extends|include)\s+(["'])(.*?)\2""")
URL_CALLS = re.compile(r"""\b(reverse|reverse_lazy|redirect|resolve_url)\s*\(\s*["']([^"']*)$""")
TAGS = ["autoescape", "block", "comment", "csrf_token", "cycle", "debug", "extends", "filter", "firstof", "for", "if",
        "ifchanged", "include", "load", "lorem", "now", "regroup", "resetcycle", "spaceless", "templatetag", "url",
        "verbatim", "widthratio", "with", "static", "trans", "translate", "blocktranslate", "else", "elif", "empty",
        "endblock", "endfor", "endif", "endwith", "endcomment", "endspaceless", "endautoescape", "endfilter", "endverbatim"]
FILTERS = ["add", "addslashes", "capfirst", "center", "cut", "date", "default", "default_if_none", "dictsort", "divisibleby",
           "escape", "filesizeformat", "first", "floatformat", "join", "json_script", "last", "length", "linebreaks",
           "linebreaksbr", "linenumbers", "ljust", "lower", "make_list", "pluralize", "random", "rjust", "safe", "slice",
           "slugify", "stringformat", "striptags", "time", "timesince", "timeuntil", "title", "truncatechars",
           "truncatewords", "unordered_list", "upper", "urlencode", "urlize", "wordcount", "wordwrap", "yesno"]
SETTINGS = ["ABSOLUTE_URL_OVERRIDES", "ADMINS", "ALLOWED_HOSTS", "APPEND_SLASH", "AUTH_PASSWORD_VALIDATORS", "AUTH_USER_MODEL",
            "AUTHENTICATION_BACKENDS", "CACHES", "CSRF_COOKIE_SECURE", "CSRF_TRUSTED_ORIGINS", "DATABASES", "DATA_UPLOAD_MAX_MEMORY_SIZE",
            "DATE_FORMAT", "DEBUG", "DEFAULT_AUTO_FIELD", "DEFAULT_FROM_EMAIL", "EMAIL_BACKEND", "EMAIL_HOST", "EMAIL_PORT",
            "EMAIL_USE_TLS", "FILE_UPLOAD_MAX_MEMORY_SIZE", "INSTALLED_APPS", "INTERNAL_IPS", "LANGUAGE_CODE", "LANGUAGES",
            "LOCALE_PATHS", "LOGGING", "LOGIN_REDIRECT_URL", "LOGIN_URL", "LOGOUT_REDIRECT_URL", "MANAGERS", "MEDIA_ROOT",
            "MEDIA_URL", "MIDDLEWARE", "ROOT_URLCONF", "SECRET_KEY", "SECURE_SSL_REDIRECT", "SERVER_EMAIL", "SESSION_COOKIE_AGE",
            "SESSION_COOKIE_SECURE", "SESSION_ENGINE", "STATIC_ROOT", "STATIC_URL", "STATICFILES_DIRS", "STORAGES", "TEMPLATES",
            "TIME_ZONE", "USE_I18N", "USE_TZ", "WSGI_APPLICATION", "ASGI_APPLICATION"]
TEMPLATE_EXT = (".html", ".htm", ".txt", ".xml", ".jinja", ".jinja2", ".j2")


def _parse(path):
    try:
        with open(path, encoding="utf-8") as f:
            return ast.parse(f.read())
    except (OSError, SyntaxError, UnicodeDecodeError, ValueError):
        return None


def _module_file(base, dotted):
    p = os.path.join(base, *dotted.split("."))
    return p + ".py" if os.path.isfile(p + ".py") else os.path.join(p, "__init__.py") if os.path.isfile(os.path.join(p, "__init__.py")) else None


def find_manage(root):
    if os.path.isfile(os.path.join(root, "manage.py")):
        return os.path.join(root, "manage.py")
    for d in sorted(os.listdir(root)) if os.path.isdir(root) else []:
        p = os.path.join(root, d, "manage.py")
        if not d.startswith(".") and os.path.isfile(p):
            return p
    return None


def _listdir(folder):
    try:
        return os.listdir(folder)
    except OSError:
        return []


def _strings(node):
    if isinstance(node, (ast.List, ast.Tuple)):
        return [e.value for e in node.elts if isinstance(e, ast.Constant) and isinstance(e.value, str)]
    return []


def _template_dir(node, base):
    """A TEMPLATES DIRS entry as a path: "x", BASE_DIR / "x", os.path.join(BASE_DIR, "x")."""
    parts = []
    while isinstance(node, ast.BinOp) and isinstance(node.op, ast.Div):
        if isinstance(node.right, ast.Constant) and isinstance(node.right.value, str):
            parts.insert(0, node.right.value)
        node = node.left
    if isinstance(node, ast.Call) and getattr(node.func, "attr", getattr(node.func, "id", "")) == "join":
        parts = [a.value for a in node.args if isinstance(a, ast.Constant) and isinstance(a.value, str)] + parts
    elif isinstance(node, ast.Constant) and isinstance(node.value, str):
        return node.value if os.path.isabs(node.value) else os.path.join(base, node.value)
    return os.path.join(base, *parts) if parts else None


def _settings(path, base):
    out = {"apps": [], "dirs": [], "app_dirs": True, "urlconf": None, "names": []}
    tree = _parse(path) if path else None
    for n in tree.body if tree else []:
        if not isinstance(n, ast.Assign) or not isinstance(n.targets[0], ast.Name):
            continue
        name = n.targets[0].id
        if name.isupper():
            out["names"].append({"name": name, "line": n.lineno})
        if name == "INSTALLED_APPS":
            out["apps"] = _strings(n.value)
        elif name == "ROOT_URLCONF" and isinstance(n.value, ast.Constant):
            out["urlconf"] = n.value.value
        elif name == "TEMPLATES" and isinstance(n.value, ast.List):
            for d in n.value.elts:
                if not isinstance(d, ast.Dict):
                    continue
                for k, v in zip(d.keys, d.values):
                    key = k.value if isinstance(k, ast.Constant) else None
                    if key == "DIRS" and isinstance(v, (ast.List, ast.Tuple)):
                        out["dirs"] += [x for x in (_template_dir(e, base) for e in v.elts) if x]
                    elif key == "APP_DIRS" and isinstance(v, ast.Constant):
                        out["app_dirs"] = bool(v.value)
    return out


def _models(path):
    tree = _parse(path)
    out = []
    for n in tree.body if tree else []:
        if isinstance(n, ast.ClassDef) and any("Model" in ast.unparse(b) for b in n.bases):
            fields = [t.id for s in n.body if isinstance(s, ast.Assign) and isinstance(s.value, ast.Call)
                      for t in s.targets if isinstance(t, ast.Name) and re.search(r"(Field|ForeignKey|OneToOneField|ManyToManyField)$", ast.unparse(s.value.func))]
            out.append({"name": n.name, "line": n.lineno, "fields": fields})
    return out


def _views(path):
    tree = _parse(path)
    return [{"name": n.name, "line": n.lineno, "kind": "class" if isinstance(n, ast.ClassDef) else "function"}
            for n in (tree.body if tree else []) if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef))]


def _admin(path):
    tree = _parse(path)
    out = []
    for n in ast.walk(tree) if tree else []:
        if isinstance(n, ast.Call) and ast.unparse(n.func).endswith(("site.register", "admin.register")) and n.args:
            out += [{"name": ast.unparse(a), "line": n.lineno} for a in (n.args[0].elts if isinstance(n.args[0], (ast.List, ast.Tuple)) else n.args[:1])]
    return out


def _urls(path, base, prefix="", seen=None):
    """URL patterns of a urls module, include()d modules followed (their routes prefixed)."""
    seen = seen or set()
    if not path or path in seen:
        return []
    seen.add(path)
    tree = _parse(path)
    out = []
    for n in ast.walk(tree) if tree else []:
        if not (isinstance(n, ast.Call) and getattr(n.func, "id", getattr(n.func, "attr", "")) in ("path", "re_path", "url") and n.args):
            continue
        route = n.args[0].value if isinstance(n.args[0], ast.Constant) and isinstance(n.args[0].value, str) else "?"
        view = n.args[1] if len(n.args) > 1 else None
        name = next((k.value.value for k in n.keywords if k.arg == "name" and isinstance(k.value, ast.Constant)), None)
        if isinstance(view, ast.Call) and getattr(view.func, "id", "") == "include" and view.args and isinstance(view.args[0], ast.Constant):
            out += _urls(_module_file(base, view.args[0].value), base, prefix + route, seen)
            continue
        out.append({"route": prefix + route, "view": ast.unparse(view) if view is not None else "", "name": name, "path": path, "line": n.lineno})
    return out


def _templates(dirs):
    out, seen = [], set()
    for d in dirs:
        for folder, subdirs, files in os.walk(d):
            subdirs[:] = [x for x in subdirs if not x.startswith(".")]
            for f in files:
                if f.endswith(TEMPLATE_EXT):
                    p = os.path.join(folder, f)
                    name = os.path.relpath(p, d).replace(os.sep, "/")
                    if name not in seen:
                        seen.add(name)
                        out.append({"name": name, "path": p})
    return out


def info(p):
    root = p.get("root") or ""
    manage = find_manage(root)
    if not manage:
        return {"django": False}
    base = os.path.dirname(manage)
    with open(manage, encoding="utf-8", errors="replace") as f:
        m = MANAGE_SETTINGS.search(f.read())
    settings_mod = m.group(1) if m else None
    settings_path = _module_file(base, settings_mod) if settings_mod else None
    s = _settings(settings_path, base)
    apps, dirs = [], list(s["dirs"])
    for entry in s["apps"]:
        mod = re.sub(r"\.apps\.\w+Config$", "", entry)
        folder = os.path.join(base, *mod.split("."))
        if mod.startswith("django.") or not os.path.isdir(folder):
            continue
        f = lambda n: os.path.join(folder, n)  # noqa: E731
        app = {"name": mod, "label": mod.split(".")[-1], "path": folder,
               "models": _models(f("models.py")), "views": _views(f("views.py")), "admin": _admin(f("admin.py")),
               "files": {k: f(k + ".py") for k in ("models", "views", "admin", "urls", "tests") if os.path.isfile(f(k + ".py"))},
               "commands": sorted(c[:-3] for c in _listdir(f(os.path.join("management", "commands"))) if c.endswith(".py") and not c.startswith("_"))}
        apps.append(app)
        if s["app_dirs"] and os.path.isdir(f("templates")):
            dirs.append(f("templates"))
    urlconf = _module_file(base, s["urlconf"]) if s["urlconf"] else None
    return {"django": True, "manage": manage, "base": base, "settings": settings_path, "settingsModule": settings_mod,
            "urlconf": urlconf, "apps": apps, "urls": _urls(urlconf, base), "templates": _templates(dirs), "settingNames": s["names"]}


def add_app(p):
    """Settings text with app `name` appended to INSTALLED_APPS, in the list's own layout and quotes: {path, text}."""
    d = info(p)
    if not d.get("django") or not d["settings"]:
        raise RefactorError("No Django settings module was found")
    with open(d["settings"], encoding="utf-8") as f:
        text = f.read()
    node = next((n.value for n in ast.parse(text).body if isinstance(n, ast.Assign) and isinstance(n.targets[0], ast.Name)
                 and n.targets[0].id == "INSTALLED_APPS" and isinstance(n.value, (ast.List, ast.Tuple))), None)
    if node is None:
        raise RefactorError("INSTALLED_APPS is not a list in " + os.path.basename(d["settings"]))
    name = p["name"]
    if name in _strings(node):
        return {"path": d["settings"], "text": text}
    src = _Src(text)
    last = node.elts[-1] if node.elts else None
    quote = "'" if last is not None and src.source(last).startswith("'") else '"'
    close = src.off(node.end_lineno, node.end_col_offset) - 1  # the ] or )
    if last is not None and last.end_lineno != node.end_lineno:  # one entry per line: a new line before the bracket
        indent = re.match(r"\s*", text.split("\n")[last.lineno - 1]).group()
        at = src.off(last.end_lineno, last.end_col_offset)
        comma = "" if text[at:close].lstrip().startswith(",") else ","
        line_end = text.index("\n", at)
        new = text[:at] + comma + text[at:line_end] + f"\n{indent}{quote}{name}{quote}," + text[line_end:]
    else:
        body = text[:close].rstrip()
        sep = "" if body.endswith(("[", "(")) else (" " if body.endswith(",") else ", ")
        new = body + f"{sep}{quote}{name}{quote}" + text[close:]
    return {"path": d["settings"], "text": new}


def _import_from(text, module, name):
    """`text` with `name` imported from `module`; an existing `from module import ...` line is extended."""
    m = re.search(rf"^from {re.escape(module)} import ([^\n(#]+?)\s*$", text, re.M)
    if m:
        if name in [x.strip() for x in m.group(1).split(",")]:
            return text
        return text[:m.end(1)] + f", {name}" + text[m.end(1):]
    lines = text.split("\n")
    last = max((i for i, ln in enumerate(lines) if re.match(r"(from \S+ )?import ", ln)), default=-1)
    if last < 0:
        return f"from {module} import {name}\n\n" + text.lstrip("\n")
    lines.insert(last + 1, f"from {module} import {name}")
    return "\n".join(lines)


def _app(p):
    d = info(p)
    app = next((a for a in d.get("apps", []) if a["label"] == p.get("app")), None)
    if not app:
        raise RefactorError(f"The app {p.get('app')} is not in INSTALLED_APPS")
    return app


def _read(path, default=""):
    try:
        with open(path, encoding="utf-8") as f:
            return f.read()
    except FileNotFoundError:
        return default


def _append(text, block, blank=2):
    body = text.rstrip("\n")
    return (body + "\n" * (blank + 1) if body else "") + block


def register_admin(p):
    """{path, text}: the app's admin.py with `admin.site.register(<model>)` and its import."""
    app, model = _app(p), p["model"]
    if model in [r["name"] for r in app["admin"]]:
        raise RefactorError(f"{model} is already registered in the admin")
    path = os.path.join(app["path"], "admin.py")
    text = _import_from(_import_from(_read(path), "django.contrib", "admin"), ".models", model)
    last = text.rstrip("\n").rsplit("\n", 1)[-1]
    return {"path": path, "text": _append(text, f"admin.site.register({model})\n", 0 if last.startswith("admin.site.register") else 1)}


def new_model(p):
    """{path, text, line}: the app's models.py with a new model class (a name field and __str__)."""
    app, name = _app(p), p["name"]
    if not name.isidentifier() or not name[0].isupper():
        raise RefactorError("A model name is a class name, like Article")
    if name in [m["name"] for m in app["models"]]:
        raise RefactorError(f"{name} already exists in models.py")
    path = os.path.join(app["path"], "models.py")
    text = _import_from(_read(path), "django.db", "models")
    new = _append(text, f"class {name}(models.Model):\n    name = models.CharField(max_length=200)\n\n    def __str__(self):\n        return self.name\n")
    return {"path": path, "text": new, "line": new.count("\n", 0, new.rindex(f"class {name}(")) + 1}


def new_view(p):
    """{path, text, line, template}: the app's views.py with a function view rendering <app>/<name>.html."""
    app, name = _app(p), p["name"]
    if not name.isidentifier():
        raise RefactorError("A view name is a function name, like article_detail")
    if name in [v["name"] for v in app["views"]]:
        raise RefactorError(f"{name} already exists in views.py")
    path = os.path.join(app["path"], "views.py")
    text = _import_from(_read(path), "django.shortcuts", "render")
    template = f"{app['label']}/{name}.html"
    new = _append(text, f"def {name}(request):\n    return render(request, \"{template}\")\n")
    return {"path": path, "text": new, "line": new.count("\n", 0, new.rindex(f"def {name}(")) + 1,
            "template": os.path.join(app["path"], "templates", *template.split("/"))}


def _string_at(line, col):
    """(text before the caret inside the string literal, the whole literal) when the caret is in one."""
    for m in re.finditer(r"""(["'])((?:\\.|(?!\1).)*)\1?""", line):
        a, b = m.start(2), m.start(2) + len(m.group(2))
        if a <= col <= b:
            return m.group(2)[: col - a], m.group(2)
    return None, None


def target(p):
    """{path, line} that a template name or URL name at the caret leads to, or None."""
    lines = p.get("source", "").split("\n")
    line = lines[p["line"] - 1] if 0 < p["line"] <= len(lines) else ""
    if (p.get("path") or "").endswith(TEMPLATE_EXT):  # tag-aware: a {% url "x" %} often sits inside href="..."
        value = next((m.group(3) for m in TEMPLATE_REFS.finditer(line) if m.start(3) <= p["column"] <= m.end(3)), None)
    else:
        _, value = _string_at(line, p["column"])
    if not value:
        return None
    d = info(p)
    if not d.get("django"):
        return None
    t = next((t for t in d["templates"] if t["name"] == value), None)
    if t:
        return {"path": t["path"], "line": 1}
    u = next((u for u in d["urls"] if u["name"] == value), None)
    return {"path": u["path"], "line": u["line"]} if u else None


def complete(p):
    """Django completions at the caret: [{label, insert, kind, detail}], or [] when none apply."""
    lines = p.get("source", "").split("\n")
    before = (lines[p["line"] - 1] if 0 < p["line"] <= len(lines) else "")[: p["column"]]
    template = (p.get("path") or "").endswith(TEMPLATE_EXT)
    want = None
    if template:
        if re.search(r"""\{%\s*(extends|include)\s+["'][^"']*$""", before):
            want = "templates"
        elif re.search(r"""\{%\s*url\s+["'][^"']*$""", before):
            want = "urls"
        elif re.search(r"\{%\s*\w*$", before):
            return [{"label": t, "insert": t, "kind": "keyword", "detail": "template tag"} for t in TAGS]
        elif re.search(r"\{\{[^}]*\|\s*\w*$", before):
            return [{"label": f, "insert": f, "kind": "function", "detail": "template filter"} for f in FILTERS]
    elif TEMPLATE_CALLS.search(before):
        want = "templates"
    elif URL_CALLS.search(before):
        want = "urls"
    elif re.search(r"\bsettings\.\w*$", before):
        want = "settings"
    if want is None:
        return []
    d = info(p)
    if not d.get("django"):
        return []
    if want == "templates":
        return [{"label": t["name"], "insert": t["name"], "kind": "file", "detail": "template"} for t in d["templates"]]
    if want == "settings":  # the project's own settings first, then Django's
        own = [n["name"] for n in d["settingNames"]]
        return ([{"label": n, "insert": n, "kind": "constant", "detail": os.path.basename(d["settings"] or "settings")} for n in own]
                + [{"label": n, "insert": n, "kind": "constant", "detail": "Django setting"} for n in SETTINGS if n not in own])
    return [{"label": u["name"], "insert": u["name"], "kind": "constant", "detail": f"/{u['route']} → {u['view']}"} for u in d["urls"] if u["name"]]
