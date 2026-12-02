"""Starts a program under debugpy (in a container, or on a server over SSH) and waits for PyTechie to attach.

argv: <host:port> program <path> [args...]  |  <host:port> module <name> [args...]
Like `python -m debugpy --listen <host:port> --wait-for-client ...`, plus a line on stderr once debugpy listens (with
the port, for port 0), so PyTechie attaches only when the port is really served: a published Docker port accepts
connections before that, and over SSH the port is chosen by the server.
"""
import os
import runpy
import sys

import debugpy

host, port = sys.argv[1].rsplit(":", 1)
bound = debugpy.listen((host, int(port)))
print(f"PYTECHIE_DEBUGPY_READY {bound[1]}", file=sys.stderr, flush=True)
debugpy.wait_for_client()

kind, target, args = sys.argv[2], sys.argv[3], sys.argv[4:]
sys.argv = [target, *args]
if kind == "module":
    sys.path[0] = os.getcwd()  # as with `python -m`: the current folder, not this script's
    runpy.run_module(target, run_name="__main__", alter_sys=True)
else:
    sys.path[0] = os.path.dirname(os.path.abspath(target))  # as with `python script.py`
    runpy.run_path(target, run_name="__main__")
