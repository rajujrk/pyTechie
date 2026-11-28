#!/usr/bin/env python3
"""PyTechie kernel: a dependency-free execution engine for the Python Console,
notebooks, the Variables view, DataFrame viewer and Plots.

Runs inside the *project* interpreter. Protocol: JSON lines.
  commands  -> stdin   {"id": 1, "cmd": "execute", "code": "..."}
  messages  <- fd dup'ed from the original stdout (fd 1/2 are captured into pipes
               so C-extension output is streamed too).
"""
import ast
import base64
import builtins
import io
import json
import os
import reprlib
import sys
import threading
import traceback
import types

SENTINEL = "\x00__pytechie_flush__\x00"
os.environ.setdefault("MPLBACKEND", "Agg")

# --- protocol channel -----------------------------------------------------------------
_proto = os.fdopen(os.dup(1), "w", buffering=1, encoding="utf-8")
_proto_lock = threading.Lock()
_current_id = None


def send(msg):
    with _proto_lock:
        _proto.write(json.dumps(msg, default=str) + "\n")
        _proto.flush()


# --- capture fd 1 / fd 2 into pipes ---------------------------------------------------
class _PipeReader(threading.Thread):
    def __init__(self, fd, name):
        super().__init__(daemon=True)
        self.fd, self.name = fd, name
        self.flushed = threading.Event()

    def _emit(self, text):
        if text:
            send({"id": _current_id, "type": "stream", "name": self.name, "text": text})

    def run(self):
        import codecs
        dec = codecs.getincrementaldecoder("utf-8")("replace")
        buf = ""
        while True:
            try:
                chunk = os.read(self.fd, 65536)
            except OSError:
                break
            if not chunk:
                break
            buf += dec.decode(chunk)
            while SENTINEL in buf:
                before, buf = buf.split(SENTINEL, 1)
                self._emit(before)
                self.flushed.set()
            # hold back a possible partial sentinel; release everything before it
            nul = buf.find("\x00")
            if nul == -1:
                self._emit(buf)
                buf = ""
            elif nul > 0:
                self._emit(buf[:nul])
                buf = buf[nul:]


def _capture(fd, name):
    r, w = os.pipe()
    os.dup2(w, fd)
    os.close(w)
    reader = _PipeReader(r, name)
    reader.start()
    return reader


_readers = {"stdout": _capture(1, "stdout"), "stderr": _capture(2, "stderr")}
sys.stdout = open(1, "w", buffering=1, encoding="utf-8", errors="replace", closefd=False)
sys.stderr = open(2, "w", buffering=1, encoding="utf-8", errors="replace", closefd=False)
sys.stdout.reconfigure(write_through=True)
sys.stderr.reconfigure(write_through=True)
_cmd_in = sys.stdin


def _drain():
    """Block until everything written to fd 1/2 so far has been forwarded."""
    for name, stream in (("stdout", sys.stdout), ("stderr", sys.stderr)):
        try:
            stream.flush()
        except Exception:
            pass
        r = _readers[name]
        r.flushed.clear()
        os.write(1 if name == "stdout" else 2, SENTINEL.encode())
        r.flushed.wait(5)


# --- stdin for user code (input()) ----------------------------------------------------
def _request_input(prompt=""):
    _drain()
    send({"id": _current_id, "type": "input_request", "prompt": str(prompt)})
    while True:
        line = _cmd_in.readline()
        if not line:
            raise EOFError
        try:
            msg = json.loads(line)
        except ValueError:
            continue
        if msg.get("cmd") == "input_reply":
            return msg.get("value", "")


class _UserStdin(io.TextIOBase):
    def readable(self):
        return True

    def readline(self, size=-1):
        return _request_input("") + "\n"

    def read(self, size=-1):
        return self.readline()


builtins.input = _request_input
sys.stdin = _UserStdin()

# --- rich display ---------------------------------------------------------------------
MAX_REPR = 50_000


def mime_bundle(obj):
    data = {}
    for meth, mime in (("_repr_html_", "text/html"), ("_repr_markdown_", "text/markdown"),
                       ("_repr_svg_", "image/svg+xml"), ("_repr_latex_", "text/latex")):
        fn = getattr(obj, meth, None)
        if callable(fn):
            try:
                val = fn()
                if isinstance(val, tuple):
                    val = val[0]
                if val:
                    data[mime] = val
            except Exception:
                pass
    for meth, mime in (("_repr_png_", "image/png"), ("_repr_jpeg_", "image/jpeg")):
        fn = getattr(obj, meth, None)
        if callable(fn):
            try:
                val = fn()
                if isinstance(val, tuple):
                    val = val[0]
                if isinstance(val, bytes):
                    data[mime] = base64.b64encode(val).decode()
            except Exception:
                pass
    # matplotlib figures passed to display()
    if type(obj).__name__ == "Figure" and hasattr(obj, "savefig"):
        data["image/png"] = _fig_png(obj)
    try:
        text = repr(obj)
    except Exception as e:  # repr of user objects can raise
        text = f"<repr failed: {e}>"
    data["text/plain"] = text[:MAX_REPR]
    return data


def display(*objs, **_):
    _drain()
    for obj in objs:
        send({"id": _current_id, "type": "display", "data": mime_bundle(obj)})


builtins.display = display


def _fig_png(fig):
    buf = io.BytesIO()
    fig.savefig(buf, format="png", bbox_inches="tight", dpi=110)
    return base64.b64encode(buf.getvalue()).decode()


def _flush_figures():
    plt = sys.modules.get("matplotlib.pyplot")
    if plt is None:
        return
    try:
        for num in plt.get_fignums():
            fig = plt.figure(num)
            send({"id": _current_id, "type": "display", "data": {"image/png": _fig_png(fig), "text/plain": f"<Figure {num}>"}, "plot": True})
        plt.close("all")
    except Exception as e:
        send({"id": _current_id, "type": "stream", "name": "stderr", "text": f"[plot capture failed: {e}]\n"})


def _patch_pyplot():
    plt = sys.modules.get("matplotlib.pyplot")
    if plt is not None and not getattr(plt.show, "_pytechie", False):
        def show(*a, **k):
            _drain()
            _flush_figures()
        show._pytechie = True
        plt.show = show


# --- execution ------------------------------------------------------------------------
user_ns = {"__name__": "__main__", "__builtins__": builtins, "display": display}
sys.modules["__main__"] = types.ModuleType("__main__")
sys.modules["__main__"].__dict__.update(user_ns)
user_ns = sys.modules["__main__"].__dict__
execution_count = 0


def execute(code):
    # exec/eval of the user's own code in their own interpreter is the purpose of this
    # kernel (same trust model as Jupyter/IPython); input only arrives from the local IDE.
    global execution_count
    execution_count += 1
    user_ns["_pytechie_cell"] = execution_count
    filename = f"<cell {execution_count}>"
    try:
        tree = ast.parse(code, filename, "exec")
        last_expr = None
        if tree.body and isinstance(tree.body[-1], ast.Expr):
            last_expr = ast.Expression(tree.body.pop().value)
        exec(compile(tree, filename, "exec"), user_ns)
        _patch_pyplot()
        result = None
        if last_expr is not None:
            result = eval(compile(last_expr, filename, "eval"), user_ns)
        _drain()
        _patch_pyplot()
        _flush_figures()
        if result is not None:
            user_ns["_"] = result
            send({"id": _current_id, "type": "result", "data": mime_bundle(result), "execution_count": execution_count})
        return "ok"
    except BaseException as e:  # KeyboardInterrupt and SystemExit included: the kernel must survive
        _drain()
        tb = traceback.format_exception(type(e), e, e.__traceback__)
        # drop the kernel's own frames
        tb = [line for line in tb if "pytechie_kernel.py" not in line]
        send({"id": _current_id, "type": "error", "ename": type(e).__name__, "evalue": str(e), "traceback": tb})
        return "error"


# --- introspection --------------------------------------------------------------------
HIDDEN = {"In", "Out", "exit", "quit", "get_ipython", "display"}

# Bounded previews for the Variables view: reprlib truncates while building, so a 10M-item
# list costs 20 items of formatting instead of an 80 MB string on every cell run.
_short = reprlib.Repr()
_short.maxstring = _short.maxother = 300
_short.maxlist = _short.maxtuple = _short.maxset = _short.maxfrozenset = _short.maxdeque = _short.maxdict = 20
_short.maxlevel = 3


def _shape(v):
    shape = getattr(v, "shape", None)
    if shape is not None:
        try:
            return "×".join(str(int(s)) for s in tuple(shape))
        except Exception:
            return str(shape)
    if isinstance(v, (list, tuple, dict, set, str, bytes)):
        return str(len(v))
    return ""


def _kind(v):
    t = type(v)
    mod = t.__module__ or ""
    if mod.startswith("pandas") and t.__name__ == "DataFrame":
        return "dataframe"
    if mod.startswith("pandas") and t.__name__ == "Series":
        return "series"
    if mod.startswith("numpy") and t.__name__ == "ndarray":
        return "ndarray" if getattr(v, "ndim", 0) in (1, 2) else "array"
    if mod.startswith("torch") and t.__name__ in ("Tensor", "Parameter"):
        return "tensor"
    if mod.startswith("polars") and t.__name__ == "DataFrame":
        return "polars"
    return "object"


def variables():
    out = []
    for name, v in list(user_ns.items()):
        if name.startswith("_") or name in HIDDEN:
            continue
        if isinstance(v, (types.ModuleType, types.FunctionType, types.BuiltinFunctionType, type)):
            continue
        try:
            r = _short.repr(v)
        except Exception as e:
            r = f"<repr failed: {e}>"
        if len(r) > 300:
            r = r[:300] + "…"
        tname = type(v).__name__
        dtype = getattr(v, "dtype", None)
        out.append({"name": name, "type": tname + (f"[{dtype}]" if dtype is not None and _kind(v) != "dataframe" else ""),
                    "shape": _shape(v), "value": r, "kind": _kind(v)})
    out.sort(key=lambda x: x["name"].lower())
    return out


def table(name, offset=0, limit=200):
    v = eval(name, user_ns)
    kind = _kind(v)
    if kind == "polars":
        v = v.to_pandas()
        kind = "dataframe"
    if kind == "tensor":
        v = v.detach().cpu().numpy()
        kind = "ndarray"
    if kind == "series":
        v = v.to_frame()
        kind = "dataframe"
    if kind == "dataframe":
        sl = v.iloc[offset:offset + limit]
        cols = [str(c) for c in v.columns]
        rows = [[str(i)] + [_cell(x) for x in row] for i, row in zip(sl.index, sl.itertuples(index=False, name=None))]
        dtypes = [str(t) for t in v.dtypes]
        stats = None
        try:
            desc = v.describe(include="all").fillna("")
            stats = {str(c): {str(k): _cell(val) for k, val in desc[c].items()} for c in desc.columns}
        except Exception:
            pass
        return {"columns": cols, "dtypes": dtypes, "rows": rows, "total": int(len(v)), "stats": stats}
    if kind in ("ndarray", "array"):
        arr = v if v.ndim == 2 else v.reshape(-1, 1) if v.ndim == 1 else v.reshape(v.shape[0], -1)
        sl = arr[offset:offset + limit]
        cols = [str(i) for i in range(arr.shape[1])]
        rows = [[str(offset + i)] + [_cell(x) for x in row] for i, row in enumerate(sl.tolist())]
        return {"columns": cols, "dtypes": [str(arr.dtype)] * len(cols), "rows": rows, "total": int(arr.shape[0]), "stats": None}
    if isinstance(v, (list, tuple)):
        sl = v[offset:offset + limit]
        return {"columns": ["value"], "dtypes": [""], "rows": [[str(offset + i), _cell(x)] for i, x in enumerate(sl)], "total": len(v), "stats": None}
    if isinstance(v, dict):
        items = list(v.items())[offset:offset + limit]
        return {"columns": ["value"], "dtypes": [""], "rows": [[str(k), _cell(x)] for k, x in items], "total": len(v), "stats": None}
    raise TypeError(f"{name} ({type(v).__name__}) cannot be viewed as a table")


def _cell(x):
    s = str(x)
    return s if len(s) <= 500 else s[:500] + "…"


def complete(code, cursor):
    code = code[:cursor]
    try:
        import jedi  # optional in the project interpreter
        lines = code.splitlines() or [""]
        if code.endswith("\n"):
            lines.append("")
        comps = jedi.Interpreter(code, [user_ns]).complete(len(lines), len(lines[-1]))
        return [{"label": c.name, "insert": c.complete, "kind": c.type} for c in comps[:200]]
    except Exception:
        import re
        import rlcompleter
        m = re.search(r"[\w.]*$", code)
        token = m.group(0) if m else ""
        comp = rlcompleter.Completer(user_ns)
        items, i = [], 0
        while i < 300:
            c = comp.complete(token, i)
            if c is None:
                break
            items.append(c)
            i += 1
        last = token.rsplit(".", 1)[-1]
        return [{"label": c.rsplit(".", 1)[-1].rstrip("("), "insert": c[len(token):].rstrip("("), "kind": "name"} for c in items if c.startswith(token)] if last or token else []


# --- main loop ------------------------------------------------------------------------
def handle(msg):
    global _current_id
    rid = msg.get("id")
    cmd = msg.get("cmd")
    # Only executions own the output stream: output printed later by background threads stays
    # tagged with the cell that started them, not with a Variables/completion request.
    if cmd == "execute":
        _current_id = rid
    try:
        if cmd == "execute":
            status = execute(msg.get("code", ""))
            send({"id": rid, "type": "done", "status": status, "execution_count": execution_count})
        elif cmd == "variables":
            send({"id": rid, "type": "variables", "vars": variables()})
        elif cmd == "table":
            send({"id": rid, "type": "table", **table(msg["name"], msg.get("offset", 0), msg.get("limit", 200))})
        elif cmd == "complete":
            send({"id": rid, "type": "completions", "items": complete(msg.get("code", ""), msg.get("cursor", 0))})
        elif cmd == "info":
            send({"id": rid, "type": "info", "python": sys.version, "executable": sys.executable, "cwd": os.getcwd()})
        elif cmd == "input_reply":
            pass
        else:
            send({"id": rid, "type": "failed", "error": f"unknown command {cmd}"})
    except BaseException as e:
        send({"id": rid, "type": "failed", "error": f"{type(e).__name__}: {e}"})


def main():
    if len(sys.argv) > 1 and os.path.isdir(sys.argv[1]):
        os.chdir(sys.argv[1])
        sys.path.insert(0, sys.argv[1])
    send({"id": None, "type": "ready", "python": sys.version.split()[0], "executable": sys.executable})
    while True:
        try:
            line = _cmd_in.readline()
        except KeyboardInterrupt:
            continue  # interrupt while idle
        if not line:
            break
        try:
            msg = json.loads(line)
        except ValueError:
            continue
        handle(msg)


if __name__ == "__main__":
    main()
