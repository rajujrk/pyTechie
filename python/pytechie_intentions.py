"""Context actions (Alt+Enter) for Python: small rewrites of the code at the caret.

Each intention is a function of the caret context that returns (title, rewrite) when it applies
and None otherwise; `rewrite()` returns {"text": new module text} (plus "caret" or "clipboard").
Rewrites reuse the source text of every sub-expression they move: only operators, keywords and
brackets are written here, so each part keeps its author's formatting and comments.
"""
import ast
import inspect
import io
import keyword
import os
import re
import string
import tokenize

from pytechie_refactor import RefactorError, _Src, _apply, _def_tokens

CMP = {ast.Eq: "==", ast.NotEq: "!=", ast.Lt: "<", ast.LtE: "<=", ast.Gt: ">", ast.GtE: ">=",
       ast.Is: "is", ast.IsNot: "is not", ast.In: "in", ast.NotIn: "not in"}
INVERSE = {ast.Eq: "!=", ast.NotEq: "==", ast.Lt: ">=", ast.LtE: ">", ast.Gt: "<=", ast.GtE: "<",
           ast.Is: "is not", ast.IsNot: "is", ast.In: "not in", ast.NotIn: "in"}
FLIPPED = {ast.Eq: "==", ast.NotEq: "!=", ast.Lt: ">", ast.LtE: ">=", ast.Gt: "<", ast.GtE: "<="}
SIMPLE_TYPES = {"int", "float", "complex", "str", "bytes", "bool", "list", "dict", "set", "tuple", "frozenset", "bytearray"}
FUNCS = (ast.FunctionDef, ast.AsyncFunctionDef)


class Ctx:
    """The module, the caret and the chain of nodes from the module down to the caret."""

    def __init__(self, p, script_factory=None):
        self.p = p
        self.src = _Src(p.get("source", ""))
        self.text = self.src.text
        self.line = p["line"]
        self.col = p["column"]
        self.caret = self.src.char_off(p["line"], p["column"])
        self.chain = []
        self.parents = {}
        self._tokens = None
        self._script = None
        self._script_factory = script_factory
        self._walk(self.src.tree, None)

    def _positioned(self, node):
        for ch in ast.iter_child_nodes(node):
            if getattr(ch, "end_lineno", None) is not None:
                yield ch
            else:  # arguments, comprehension, withitem, ...: look through them
                yield from self._positioned(ch)

    def _walk(self, node, parent):
        self.chain.append(node)
        self.parents[node] = parent
        for ch in self._positioned(node):
            a, b = self.src.seg(ch)
            if a <= self.caret <= b:
                self._walk(ch, node)
                return

    @property
    def script(self):
        if self._script is None and self._script_factory:
            self._script = self._script_factory()
        return self._script

    @property
    def tokens(self):
        if self._tokens is None:
            try:
                self._tokens = list(tokenize.generate_tokens(io.StringIO(self.text).readline))
            except (tokenize.TokenError, SyntaxError, IndentationError):
                self._tokens = []
        return self._tokens

    def find(self, *types):
        for n in reversed(self.chain):
            if isinstance(n, types):
                return n
        return None

    def stmt(self):
        return self.find(ast.stmt)

    def t(self, node):
        a, b = self.src.seg(node)
        return self.text[a:b]

    def replace(self, node, new):
        a, b = self.src.seg(node)
        return self.text[:a] + new + self.text[b:]

    def indent(self, stmt):
        line = self.src.lines[stmt.lineno - 1]
        return line[: len(line) - len(line.lstrip())]

    def lines(self, first, last):
        return self.src.lines[first - 1:last]

    def replace_lines(self, first, last, new_lines):
        a = self.src.starts[first - 1]
        b = min(self.src.starts[last] - 1, len(self.text))
        return self.text[:a] + "\n".join(new_lines) + self.text[b:]

    def alone(self, stmt):
        """The statement has its lines to itself (nothing before it or after it but a comment)."""
        a, b = self.src.seg(stmt)
        before = self.text[self.src.starts[stmt.lineno - 1]:a]
        after = self.text[b:min(self.src.starts[stmt.end_lineno] - 1, len(self.text))]
        return not before.strip() and (not after.strip() or after.strip().startswith("#"))

    def colon_line(self, line, col):
        """Line of the block-opening ':' at or after (line, col)."""
        depth = 0
        for t in self.tokens:
            if t.start < (line, col):
                continue
            if t.type == tokenize.OP:
                if t.string in "([{":
                    depth += 1
                elif t.string in ")]}":
                    depth -= 1
                elif t.string == ":" and depth <= 0:
                    return t.start[0]
        return None

    def header_end(self, node, sub):
        """Line of the ':' ending a compound statement's header, the header expression being `sub`."""
        line, col = self.src.line_col(self.src.seg(sub)[1])
        return self.colon_line(line, col)

    def multiline_strings(self, first, last):
        return any(t.type == tokenize.STRING and t.start[0] != t.end[0] and first <= t.start[0] <= last for t in self.tokens)

    def string_token(self):
        for t in self.tokens:
            if t.type == tokenize.STRING and t.start <= (self.line, self.col) <= t.end:
                return t
        return None

    def token_span(self, t):
        return self.src.char_off(*t.start), self.src.char_off(*t.end)


# ------------------------------------------------------------------------------- expressions

def _prec(n):
    if isinstance(n, (ast.Lambda, ast.NamedExpr)):
        return 0
    if isinstance(n, ast.IfExp):
        return 1
    if isinstance(n, ast.BoolOp):
        return 2 if isinstance(n.op, ast.Or) else 3
    if isinstance(n, ast.UnaryOp) and isinstance(n.op, ast.Not):
        return 4
    if isinstance(n, ast.Compare):
        return 5
    if isinstance(n, (ast.BinOp, ast.UnaryOp)):
        return 6
    if isinstance(n, ast.Await):
        return 7
    return 9


def _need(parent, node):
    """The lowest precedence a replacement of `node` may have inside `parent` without parentheses."""
    if isinstance(parent, ast.BoolOp):
        return 3 if isinstance(parent.op, ast.Or) else 4
    if isinstance(parent, ast.UnaryOp):
        return 4 if isinstance(parent.op, ast.Not) else 7
    if isinstance(parent, ast.Compare):
        return 6
    if isinstance(parent, ast.BinOp):
        return 7
    if isinstance(parent, (ast.Attribute, ast.Subscript, ast.Await, ast.Starred)) and getattr(parent, "value", None) is node:
        return 9
    if isinstance(parent, ast.Call) and parent.func is node:
        return 9
    if isinstance(parent, ast.IfExp):
        return 2
    return 1


def _wrap(text, prec, need):
    return f"({text})" if prec < need else text


def _operand(c, node, need):
    text = c.t(node)
    if isinstance(node, ast.Tuple) and not text.startswith("("):
        return f"({text})"
    return _wrap(text, _prec(node), need)


def _negate(c, n):
    """(text, precedence) of the negation of `n`, simplified where that reads better."""
    if isinstance(n, ast.UnaryOp) and isinstance(n.op, ast.Not):
        return _operand(c, n.operand, 1), _prec(n.operand)
    if isinstance(n, ast.Compare) and len(n.ops) == 1 and type(n.ops[0]) in INVERSE:
        return f"{_operand(c, n.left, 6)} {INVERSE[type(n.ops[0])]} {_operand(c, n.comparators[0], 6)}", 5
    if isinstance(n, ast.Constant) and isinstance(n.value, bool):
        return str(not n.value), 9
    return f"not {_operand(c, n, 4)}", 4


INTENTIONS = []


def intention(fn):
    INTENTIONS.append(fn)
    return fn


@intention
def flip_comparison(c):
    n = c.find(ast.Compare)
    if n is None or len(n.ops) != 1 or type(n.ops[0]) not in FLIPPED:
        return None
    op, flipped = CMP[type(n.ops[0])], FLIPPED[type(n.ops[0])]
    new = f"{_operand(c, n.comparators[0], 6)} {flipped} {_operand(c, n.left, 6)}"
    title = f"Flip '{op}'" if op == flipped else f"Flip '{op}' to '{flipped}'"
    return title, lambda: {"text": c.replace(n, new)}


@intention
def negate_comparison(c):
    n = c.find(ast.Compare)
    if n is None or len(n.ops) != 1 or type(n.ops[0]) not in INVERSE:
        return None
    op, inv = CMP[type(n.ops[0])], INVERSE[type(n.ops[0])]
    inverted = f"{_operand(c, n.left, 6)} {inv} {_operand(c, n.comparators[0], 6)}"
    parent = c.parents.get(n)
    if isinstance(parent, ast.UnaryOp) and isinstance(parent.op, ast.Not):  # not a == b  ->  a != b
        new = _wrap(inverted, 5, _need(c.parents.get(parent), parent))
        return f"Negate '{op}' to '{inv}'", lambda: {"text": c.replace(parent, new)}
    new = _wrap(f"not {inverted}", 4, _need(parent, n))
    return f"Negate '{op}' to 'not {inv}'", lambda: {"text": c.replace(n, new)}


@intention
def demorgan(c):
    n = c.find(ast.BoolOp)
    if n is None:
        return None
    opp = "or" if isinstance(n.op, ast.And) else "and"
    need = 3 if opp == "or" else 4
    inner = f" {opp} ".join(_wrap(*_negate(c, v), need) for v in n.values)
    parent = c.parents.get(n)
    if isinstance(parent, ast.UnaryOp) and isinstance(parent.op, ast.Not):  # not (a and b) -> not a or not b
        target, new = parent, _wrap(inner, 2 if opp == "or" else 3, _need(c.parents.get(parent), parent))
    else:  # a and b -> not (not a or not b)
        target, new = n, _wrap(f"not ({inner})", 4, _need(parent, n))
    return "Apply De Morgan's law", lambda: {"text": c.replace(target, new)}


# ---------------------------------------------------------------------------------- strings

def _literal(c, node):
    """(prefix, quote, body) of `node` when it is one plain (non-f, non-bytes) string literal."""
    if not (isinstance(node, ast.Constant) and isinstance(node.value, str)):
        return None
    m = re.match(r'^([rRuU]?)("""|\'\'\'|"|\')(.*)\2$', c.t(node), re.S)
    return (m.group(1), m.group(2), m.group(3)) if m else None


def _braces(literal):
    return literal.replace("{", "{{").replace("}", "}}")


def _fexpr(c, node, quote, suffix=""):
    """The text of `node` as an f-string replacement field, or None when it cannot be one."""
    text = c.t(node)
    if suffix and _prec(node) < 9:
        text = f"({text})"
    elif isinstance(node, (ast.Lambda, ast.NamedExpr)):
        text = f"({text})"
    if "\\" in text or quote[0] in text or "#" in text:
        return None
    if text.startswith("{"):
        text = " " + text
    return text + suffix


def _fstring(prefix, quote, parts):
    return "f" + prefix.replace("u", "").replace("U", "") + quote + "".join(parts) + quote


def _from_format(c, call):
    f = call.func
    if not (isinstance(f, ast.Attribute) and f.attr == "format"):
        return None
    lit = _literal(c, f.value)
    if not lit or any(isinstance(a, ast.Starred) for a in call.args) or any(k.arg is None for k in call.keywords):
        return None
    prefix, quote, body = lit
    try:
        fields = list(string.Formatter().parse(body))
    except ValueError:
        return None
    kw = {k.arg: k.value for k in call.keywords}
    out, auto = [], 0
    for literal, field, spec, conv in fields:
        out.append(_braces(literal))
        if field is None:
            continue
        key, rest = re.match(r"^([^.\[]*)(.*)$", field).groups()
        if key == "":
            if auto >= len(call.args):
                return None
            node, auto = call.args[auto], auto + 1
        elif key.isdigit():
            if int(key) >= len(call.args):
                return None
            node = call.args[int(key)]
        else:
            node = kw.get(key)
            if node is None:
                return None
        expr = _fexpr(c, node, quote, rest)
        if expr is None or (spec and "{" in spec):
            return None
        out.append("{" + expr + (f"!{conv}" if conv else "") + (f":{spec}" if spec else "") + "}")
    return _fstring(prefix, quote, out)


PERCENT = re.compile(r"%(?:\((\w+)\))?([-+ #0]*)(\d+|\*)?(?:\.(\d+|\*))?([diouxXeEfFgGcrsa%])")


def _from_percent(c, node):
    if not (isinstance(node, ast.BinOp) and isinstance(node.op, ast.Mod)) or isinstance(node.right, ast.Dict):
        return None
    lit = _literal(c, node.left)
    if not lit:
        return None
    prefix, quote, body = lit
    values = node.right.elts if isinstance(node.right, ast.Tuple) else [node.right]
    out, pos, i = [], 0, 0
    for m in PERCENT.finditer(body):
        out.append(_braces(body[pos:m.start()]))
        pos = m.end()
        name, flags, width, precision, conv = m.groups()
        if conv == "%":
            out.append("%")
            continue
        if name or width == "*" or precision == "*" or "-" in flags or "#" in flags or i >= len(values):
            return None
        value, i = values[i], i + 1
        if isinstance(value, ast.Starred):
            return None
        expr = _fexpr(c, value, quote)
        if expr is None:
            return None
        if conv in "sra":
            if flags or width or precision:
                return None
            out.append("{" + expr + ("" if conv == "s" else f"!{conv}") + "}")
        else:
            sign = "+" if "+" in flags else " " if " " in flags else ""
            spec = sign + ("0" if "0" in flags else "") + (width or "") + (f".{precision}" if precision else "") + ("d" if conv in "iu" else conv)
            out.append("{" + expr + ":" + spec + "}")
    if i != len(values):
        return None
    out.append(_braces(body[pos:]))
    return _fstring(prefix, quote, out)


def _from_concat(c, node):
    if not (isinstance(node, ast.BinOp) and isinstance(node.op, ast.Add)):
        return None
    parts = []

    def flat(n):
        if isinstance(n, ast.BinOp) and isinstance(n.op, ast.Add):
            flat(n.left)
            parts.append(n.right)
        else:
            parts.append(n)

    flat(node)
    lits = [_literal(c, p) for p in parts]
    first = next((x for x in lits if x), None)
    if first is None or all(lits):
        return None
    prefix, quote = first[0], first[1]
    out = []
    for p, lit in zip(parts, lits):
        if lit:
            if lit[0].lower().replace("u", "") != prefix.lower().replace("u", "") or (lit[1] != quote and quote[0] in lit[2]):
                return None
            out.append(_braces(lit[2]))
            continue
        inner = p.args[0] if (isinstance(p, ast.Call) and isinstance(p.func, ast.Name) and p.func.id == "str" and len(p.args) == 1 and not p.keywords) else p
        expr = _fexpr(c, inner, quote)
        if expr is None:
            return None
        out.append("{" + expr + "}")
    return _fstring(prefix, quote, out)


@intention
def convert_to_fstring(c):
    for n in reversed(c.chain):
        if isinstance(n, ast.stmt):
            return None
        new = None
        if isinstance(n, ast.Call):
            new = _from_format(c, n)
        elif isinstance(n, ast.BinOp) and isinstance(n.op, ast.Mod):
            new = _from_percent(c, n)
        elif isinstance(n, ast.BinOp) and isinstance(n.op, ast.Add):
            top = n  # the whole a + b + c chain
            while isinstance(c.parents.get(top), ast.BinOp) and isinstance(c.parents[top].op, ast.Add) and c.parents[top].left is top:
                top = c.parents[top]
            new = _from_concat(c, top)
            n = top
        if new is not None:
            target = n
            return "Convert to f-string", lambda: {"text": c.replace(target, new)}
    return None


@intention
def toggle_quotes(c):
    t = c.string_token()
    if t is None:
        return None
    m = re.match(r"^([rRuUbB]{0,2})('|\")(.*)\2$", t.string, re.S)
    if not m or t.string[len(m.group(1)):len(m.group(1)) + 3] in ('"""', "'''"):
        return None
    prefix, quote, body = m.groups()
    other = '"' if quote == "'" else "'"
    if other in body or "\\" + quote in body:
        return None
    a, b = c.token_span(t)
    new = prefix + other + body + other
    title = "Convert single-quoted string to double-quoted string" if quote == "'" else "Convert double-quoted string to single-quoted string"
    return title, lambda: {"text": c.text[:a] + new + c.text[b:]}


@intention
def copy_string_literal(c):
    t = c.string_token()
    if t is None:
        return None
    try:
        value = ast.literal_eval(t.string)
    except (ValueError, SyntaxError):
        return None
    if not isinstance(value, str):
        return None
    return "Copy string literal to clipboard", lambda: {"clipboard": value}


# ------------------------------------------------------------------------------ collections

def _collection(c):
    for n in reversed(c.chain):
        if isinstance(n, ast.stmt):
            return None
        if isinstance(n, (ast.List, ast.Tuple, ast.Set)) and not isinstance(getattr(n, "ctx", None), (ast.Store, ast.Del)):
            return n
    return None


def _collection_text(c, node, kind):
    body = ", ".join(c.t(e) for e in node.elts)
    if kind == "list":
        return f"[{body}]"
    if kind == "tuple":
        return f"({body},)" if len(node.elts) == 1 else f"({body})"
    return f"{{{body}}}" if node.elts else "set()"


def _convert_collection(kind, cls):
    def fn(c):
        n = _collection(c)
        if n is None or isinstance(n, cls):
            return None
        return f"Convert collection to {kind}", lambda: {"text": c.replace(n, _collection_text(c, n, kind))}
    fn.__name__ = f"convert_to_{kind}"
    return intention(fn)


_convert_collection("list", ast.List)
_convert_collection("tuple", ast.Tuple)
_convert_collection("set", ast.Set)


@intention
def dict_literal_to_call(c):
    n = c.find(ast.Dict)
    if n is None:
        return None
    keys = [k.value if isinstance(k, ast.Constant) else None for k in n.keys]
    if any(not isinstance(k, str) or not k.isidentifier() or keyword.iskeyword(k) for k in keys):
        return None
    new = "dict(" + ", ".join(f"{k}={c.t(v)}" for k, v in zip(keys, n.values)) + ")"
    return "Replace dict literal with dict() call", lambda: {"text": c.replace(n, new)}


@intention
def dict_call_to_literal(c):
    for n in reversed(c.chain):
        if isinstance(n, ast.stmt):
            return None
        if isinstance(n, ast.Call) and isinstance(n.func, ast.Name) and n.func.id == "dict" and not n.args and all(k.arg for k in n.keywords):
            new = "{" + ", ".join(f'"{k.arg}": {c.t(k.value)}' for k in n.keywords) + "}"
            return "Replace dict() call with dict literal", lambda: {"text": c.replace(n, new)}
    return None


# ------------------------------------------------------------------------------- statements

def _header_if(c):
    n = c.find(ast.If)
    if n is None or not (n.lineno <= c.line <= n.test.end_lineno):
        return None
    if c.src.lines[n.lineno - 1].lstrip().startswith("elif"):
        return None
    colon = c.header_end(n, n.test)
    if colon is None or n.body[0].lineno <= colon:
        return None  # one-line `if x: y`
    return n, colon


def _else_line(c, n):
    if not n.orelse:
        return None
    ind = c.indent(n)
    for ln in range(n.body[-1].end_lineno + 1, n.orelse[0].lineno + 1):
        s = c.src.lines[ln - 1]
        if s.startswith(ind) and re.match(r"else\s*:", s[len(ind):]):
            return ln
    return None  # elif


@intention
def invert_if(c):
    h = _header_if(c)
    if h is None:
        return None
    n, colon = h
    el = _else_line(c, n)
    if el is None or n.orelse[0].lineno <= el:
        return None

    def run():
        ind = c.indent(n)
        neg = _negate(c, n.test)[0]
        new = [f"{ind}if {neg}:"] + c.lines(el + 1, n.end_lineno) + [f"{ind}else:"] + c.lines(colon + 1, el - 1)
        return {"text": c.replace_lines(n.lineno, n.end_lineno, new)}
    return "Invert 'if' condition", run


@intention
def split_if(c):
    h = _header_if(c)
    if h is None:
        return None
    n, colon = h
    if n.orelse or not (isinstance(n.test, ast.BoolOp) and isinstance(n.test.op, ast.And)) or c.multiline_strings(colon + 1, n.end_lineno):
        return None

    def run():
        ind = c.indent(n)
        unit = c.indent(n.body[0])[len(ind):] or "    "
        first = _operand(c, n.test.values[0], 1)
        rest = " and ".join(_operand(c, v, 3) for v in n.test.values[1:])
        body = [unit + line if line.strip() else line for line in c.lines(colon + 1, n.end_lineno)]
        new = [f"{ind}if {first}:", f"{ind}{unit}if {rest}:"] + body
        return {"text": c.replace_lines(n.lineno, n.end_lineno, new)}
    return "Split into 2 'if' statements", run


@intention
def join_if(c):
    h = _header_if(c)
    if h is None:
        return None
    n, colon = h
    if n.orelse or len(n.body) != 1 or not isinstance(n.body[0], ast.If):
        return None
    inner = n.body[0]
    if inner.orelse or c.src.lines[inner.lineno - 1].lstrip().startswith("elif"):
        return None
    inner_colon = c.header_end(inner, inner.test)
    if inner_colon is None or inner.body[0].lineno <= inner_colon or c.multiline_strings(inner_colon + 1, inner.end_lineno):
        return None

    def run():
        ind = c.indent(n)
        unit = c.indent(inner)[len(ind):]
        cond = f"{_operand(c, n.test, 3)} and {_operand(c, inner.test, 3)}"
        body = [ind + line[len(ind) + len(unit):] if line.startswith(ind + unit) else line for line in c.lines(inner_colon + 1, inner.end_lineno)]
        return {"text": c.replace_lines(n.lineno, n.end_lineno, [f"{ind}if {cond}:"] + body)}
    return "Merge with the nested 'if'", run


@intention
def lambda_to_function(c):
    s = c.stmt()
    if not (isinstance(s, ast.Assign) and len(s.targets) == 1 and isinstance(s.targets[0], ast.Name) and isinstance(s.value, ast.Lambda)) or not c.alone(s):
        return None

    def run():
        ind = c.indent(s)
        new = [f"{ind}def {s.targets[0].id}({ast.unparse(s.value.args)}):", f"{ind}    return {c.t(s.value.body)}"]
        return {"text": c.replace_lines(s.lineno, s.end_lineno, new)}
    return "Convert lambda to function", run


@intention
def ternary_to_if(c):
    s = c.stmt()
    if isinstance(s, ast.Assign) and len(s.targets) == 1 and isinstance(s.value, ast.IfExp):
        lhs, e = c.t(s.targets[0]) + " = ", s.value
    elif isinstance(s, ast.Return) and isinstance(s.value, ast.IfExp):
        lhs, e = "return ", s.value
    else:
        return None
    if not c.alone(s):
        return None

    def run():
        ind = c.indent(s)
        new = [f"{ind}if {c.t(e.test)}:", f"{ind}    {lhs}{c.t(e.body)}", f"{ind}else:", f"{ind}    {lhs}{c.t(e.orelse)}"]
        return {"text": c.replace_lines(s.lineno, s.end_lineno, new)}
    return "Replace conditional expression with 'if' statement", run


@intention
def comprehension_to_loop(c):
    s = c.stmt()
    if not (isinstance(s, ast.Assign) and len(s.targets) == 1 and isinstance(s.value, (ast.ListComp, ast.SetComp, ast.DictComp))):
        return None
    comp = s.value
    if any(g.is_async for g in comp.generators) or not c.alone(s):
        return None
    kind = {ast.ListComp: "list", ast.SetComp: "set", ast.DictComp: "dict"}[type(comp)]

    def run():
        ind, unit = c.indent(s), "    "
        name = c.t(s.targets[0])
        new = [f"{ind}{name} = " + {"list": "[]", "set": "set()", "dict": "{}"}[kind]]
        depth = 0
        for g in comp.generators:
            new.append(f"{ind}{unit * depth}for {c.t(g.target)} in {c.t(g.iter)}:")
            depth += 1
            for cond in g.ifs:
                new.append(f"{ind}{unit * depth}if {c.t(cond)}:")
                depth += 1
        if kind == "list":
            new.append(f"{ind}{unit * depth}{name}.append({c.t(comp.elt)})")
        elif kind == "set":
            new.append(f"{ind}{unit * depth}{name}.add({c.t(comp.elt)})")
        else:
            new.append(f"{ind}{unit * depth}{name}[{c.t(comp.key)}] = {c.t(comp.value)}")
        return {"text": c.replace_lines(s.lineno, s.end_lineno, new)}
    return f"Convert {kind} comprehension to 'for' loop", run


@intention
def for_to_yield_from(c):
    n = c.find(ast.For)
    if n is None or not (n.lineno <= c.line <= n.iter.end_lineno) or n.orelse or len(n.body) != 1 or not isinstance(n.target, ast.Name):
        return None
    b = n.body[0]
    if not (isinstance(b, ast.Expr) and isinstance(b.value, ast.Yield) and isinstance(b.value.value, ast.Name) and b.value.value.id == n.target.id) or not c.alone(n):
        return None
    return "Replace 'for' loop with 'yield from'", lambda: {"text": c.replace_lines(n.lineno, n.end_lineno, [f"{c.indent(n)}yield from {c.t(n.iter)}"])}


def _returns_value(fn):
    stack = list(fn.body)
    while stack:
        n = stack.pop()
        if isinstance(n, ast.Return) and n.value is not None:
            return True
        if not isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef, ast.Lambda, ast.ClassDef)):
            stack.extend(ast.iter_child_nodes(n))
    return False


def _docstring(fmt, params, returns, ind):
    lines = [f'{ind}"""', ind]
    if fmt == "google":
        if params:
            lines += ["", f"{ind}Args:"] + [f"{ind}    {p}:" for p in params]
        if returns:
            lines += ["", f"{ind}Returns:", f"{ind}    "]
    elif fmt == "numpy":
        if params:
            lines += ["", f"{ind}Parameters", f"{ind}----------"] + [f"{ind}{p} :" for p in params]
        if returns:
            lines += ["", f"{ind}Returns", f"{ind}-------", f"{ind}"]
    elif fmt != "plain":
        if params or returns:
            lines.append("")
        lines += [f"{ind}:param {p}:" for p in params] + ([f"{ind}:return:"] if returns else [])
    return lines + [f'{ind}"""']


@intention
def generate_docstring(c):
    fn = c.find(*FUNCS)
    if fn is None or ast.get_docstring(fn, clean=False) is not None:
        return None
    _, _, rp = _def_tokens(c.src, fn)
    line, col = c.src.line_col(rp)
    colon = c.colon_line(line, col)
    if colon is None or not (fn.lineno <= c.line <= colon) or fn.body[0].lineno <= colon:
        return None

    def run():
        a = fn.args
        params = [x.arg for x in a.posonlyargs + a.args + a.kwonlyargs] + [x.arg for x in (a.vararg, a.kwarg) if x]
        if params and params[0] in ("self", "cls") and isinstance(c.parents.get(fn), ast.ClassDef):
            params = params[1:]
        returns = (fn.returns is not None and not (isinstance(fn.returns, ast.Constant) and fn.returns.value is None)) or _returns_value(fn)
        ind = c.indent(fn.body[0])
        lines = _docstring(c.p.get("docstring_format") or "rest", params, returns, ind)
        at = c.src.starts[colon]
        return {"text": c.text[:at] + "\n".join(lines) + "\n" + c.text[at:], "caret": [colon + 2, len(ind)]}
    return "Insert documentation string stub", run


# ---------------------------------------------------------------------------------- jedi-backed

@intention
def annotate_variable(c):
    s = c.stmt()
    if not (isinstance(s, ast.Assign) and len(s.targets) == 1 and isinstance(s.targets[0], ast.Name)):
        return None
    a, b = c.src.seg(s.targets[0])
    if not (a <= c.caret <= b) or c.script is None:
        return None
    names = c.script.infer(*c.src.line_col(a))
    if len(names) != 1 or names[0].type != "instance" or names[0].module_name != "builtins" or names[0].name not in SIMPLE_TYPES:
        return None
    t = names[0].name
    return f"Add type annotation '{t}'", lambda: {"text": c.text[:b] + f": {t}" + c.text[b:]}


def _call_at(c):
    for n in reversed(c.chain):
        if isinstance(n, ast.stmt):
            return None
        if isinstance(n, ast.Call) and c.caret > c.src.seg(n.func)[1]:
            return n
    return None


def _signature(c, call):
    if c.script is None:
        return None
    paren = c.text.index("(", c.src.seg(call.func)[1])
    sigs = c.script.get_signatures(*c.src.line_col(paren + 1))
    return sigs[0] if len(sigs) == 1 else None


def _arg_value(c, node):
    text = c.t(node)
    if isinstance(node, ast.NamedExpr) or (isinstance(node, ast.GeneratorExp) and not text.startswith("(")):
        return f"({text})"
    return text


@intention
def add_argument_names(c):
    call = _call_at(c)
    if call is None or not call.args or any(isinstance(a, ast.Starred) for a in call.args):
        return None
    sig = _signature(c, call)
    if sig is None:
        return None
    params, n = sig.params, len(call.args)
    used = {k.arg for k in call.keywords}
    k = n
    while k > 0 and k - 1 < len(params) and params[k - 1].kind == inspect.Parameter.POSITIONAL_OR_KEYWORD and params[k - 1].name not in used:
        k -= 1
    if k == n or n > len(params):
        return None

    def run():
        edits = [(*c.src.seg(call.args[i]), f"{params[i].name}={_arg_value(c, call.args[i])}") for i in range(k, n)]
        return {"text": _apply(c.text, edits)}
    return "Add names to call arguments", run


@intention
def remove_argument_names(c):
    call = _call_at(c)
    if call is None or not call.keywords or any(k.arg is None for k in call.keywords) or any(isinstance(a, ast.Starred) for a in call.args):
        return None
    sig = _signature(c, call)
    if sig is None:
        return None
    params = sig.params
    by_name = {k.arg: k for k in call.keywords}
    idx, positional = len(call.args), []
    while idx < len(params) and params[idx].kind in (inspect.Parameter.POSITIONAL_ONLY, inspect.Parameter.POSITIONAL_OR_KEYWORD) and params[idx].name in by_name:
        positional.append(by_name.pop(params[idx].name))
        idx += 1
    if not positional:
        return None

    def run():
        args = [c.t(a) for a in call.args] + [_arg_value(c, k.value) for k in positional]
        args += [f"{k.arg}={c.t(k.value)}" for k in call.keywords if k.arg in by_name]
        paren = c.text.index("(", c.src.seg(call.func)[1])
        end = c.src.seg(call)[1]
        return {"text": c.text[:paren] + "(" + ", ".join(args) + ")" + c.text[end:]}
    return "Remove argument names", run


# ------------------------------------------------------------------------------------ imports

def _module_level(c, s):
    return isinstance(c.parents.get(s), ast.Module)


def _dotted(n):
    parts = []
    while isinstance(n, ast.Attribute):
        parts.append(n.attr)
        n = n.value
    if isinstance(n, ast.Name):
        parts.append(n.id)
        return ".".join(reversed(parts))
    return None


def _defined_names(tree):
    out = set()
    for n in ast.walk(tree):
        if isinstance(n, ast.Name) and isinstance(n.ctx, ast.Store):
            out.add(n.id)
        elif isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
            out.add(n.name)
        elif isinstance(n, ast.arg):
            out.add(n.arg)
        elif isinstance(n, (ast.Import, ast.ImportFrom)):
            out.update((a.asname or a.name).split(".")[0] for a in n.names)
    return out


@intention
def import_to_from(c):
    s = c.stmt()
    if not isinstance(s, ast.Import) or len(s.names) != 1 or not _module_level(c, s):
        return None
    alias = s.names[0]
    prefix = alias.asname or alias.name
    root = prefix.split(".")[0]
    uses, roots = [], set()
    for n in ast.walk(c.src.tree):
        if isinstance(n, ast.Attribute) and isinstance(n.ctx, ast.Load) and _dotted(n.value) == prefix:
            uses.append(n)
            r = n.value
            while isinstance(r, ast.Attribute):
                r = r.value
            roots.add(id(r))
    if not uses or any(isinstance(n, ast.Name) and n.id == root and id(n) not in roots for n in ast.walk(c.src.tree)):
        return None
    members = sorted({u.attr for u in uses})
    if set(members) & _defined_names(c.src.tree):
        return None

    def run():
        edits = [(*c.src.seg(u), u.attr) for u in uses] + [(*c.src.seg(s), f"from {alias.name} import {', '.join(members)}")]
        return {"text": _apply(c.text, edits)}
    return f"Convert to 'from {alias.name} import …'", run


@intention
def from_to_import(c):
    s = c.stmt()
    if not isinstance(s, ast.ImportFrom) or s.level or not s.module or any(a.name == "*" for a in s.names) or not _module_level(c, s):
        return None
    names = {a.asname or a.name: a.name for a in s.names}
    uses = [n for n in ast.walk(c.src.tree) if isinstance(n, ast.Name) and n.id in names]
    if any(not isinstance(u.ctx, ast.Load) for u in uses):
        return None
    shadowing = {n.name for n in ast.walk(c.src.tree) if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef))}
    shadowing |= {n.arg for n in ast.walk(c.src.tree) if isinstance(n, ast.arg)}
    if shadowing & set(names):
        return None

    def run():
        edits = [(*c.src.seg(u), f"{s.module}.{names[u.id]}") for u in uses] + [(*c.src.seg(s), f"import {s.module}")]
        return {"text": _apply(c.text, edits)}
    return f"Convert to 'import {s.module}'", run


def _package(path):
    """Dotted package of a module file, from the __init__.py files above it ('' outside a package)."""
    d = os.path.dirname(os.path.abspath(path))
    parts = []
    while os.path.exists(os.path.join(d, "__init__.py")):
        parts.append(os.path.basename(d))
        parent = os.path.dirname(d)
        if parent == d:
            break
        d = parent
    return list(reversed(parts))


def _replace_from(c, s, module):
    head = re.match(r"from\s+(\.*\s*[\w.]*)\s+import\b", c.t(s))
    if not head:
        return None
    a = c.src.seg(s)[0]
    return c.text[:a + head.start(1)] + module + c.text[a + head.end(1):]


@intention
def relative_to_absolute(c):
    s = c.stmt()
    path = c.p.get("path")
    if not isinstance(s, ast.ImportFrom) or not s.level or not path:
        return None
    pkg = _package(path)
    if not pkg or s.level > len(pkg):
        return None
    module = ".".join(pkg[: len(pkg) - (s.level - 1)] + ([s.module] if s.module else []))
    new = _replace_from(c, s, module)
    return ("Convert to absolute import", lambda: {"text": new}) if new else None


@intention
def absolute_to_relative(c):
    s = c.stmt()
    path = c.p.get("path")
    if not isinstance(s, ast.ImportFrom) or s.level or not s.module or not path:
        return None
    pkg, mod = _package(path), s.module.split(".")
    if not pkg or mod[0] != pkg[0]:
        return None
    common = 0
    while common < min(len(pkg), len(mod)) and pkg[common] == mod[common]:
        common += 1
    new = _replace_from(c, s, "." * (len(pkg) - common + 1) + ".".join(mod[common:]))
    return ("Convert to relative import", lambda: {"text": new}) if new else None


BY_ID = {fn.__name__: fn for fn in INTENTIONS}


def available(p, script_factory=None):
    """[{id, title}] of the context actions at the caret."""
    try:
        c = Ctx(p, script_factory)
    except (SyntaxError, ValueError):
        return []
    out = []
    for fn in INTENTIONS:
        try:
            r = fn(c)
        except Exception:  # one broken check must not hide the others
            continue
        if r:
            out.append({"id": fn.__name__, "title": r[0]})
    return out


def apply(p, script_factory=None):
    c = Ctx(p, script_factory)
    fn = BY_ID.get(p.get("id"))
    r = fn(c) if fn else None
    if not r:
        raise RefactorError("This action is no longer available here")
    return r[1]()
