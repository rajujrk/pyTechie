"""End-to-end tests for pytechie_kernel.py over its JSON-lines protocol."""
import json
import os
import signal
import subprocess
import sys
import time
import unittest

KERNEL = os.path.join(os.path.dirname(__file__), "..", "pytechie_kernel.py")


class Kernel:
    def __init__(self, env=None):
        self.p = subprocess.Popen([sys.executable, "-u", KERNEL], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                  stderr=subprocess.PIPE, text=True, bufsize=1, env=env)
        ready = json.loads(self.p.stdout.readline())
        assert ready["type"] == "ready", ready
        self.n = 0

    def send(self, cmd, **kw):
        self.n += 1
        self.p.stdin.write(json.dumps({"id": self.n, "cmd": cmd, **kw}) + "\n")
        self.p.stdin.flush()
        return self.n

    def collect(self, rid, until=("done", "variables", "table", "completions", "failed", "info")):
        msgs = []
        while True:
            m = json.loads(self.p.stdout.readline())
            if m.get("id") != rid:
                continue
            msgs.append(m)
            if m["type"] in until or m["type"] == "input_request":
                return msgs

    def run(self, code):
        return self.collect(self.send("execute", code=code))

    def close(self):
        self.p.kill()
        self.p.wait()


class KernelTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.k = Kernel()

    @classmethod
    def tearDownClass(cls):
        cls.k.close()

    def text(self, msgs, name="stdout"):
        return "".join(m["text"] for m in msgs if m["type"] == "stream" and m["name"] == name)

    def test_stdout_and_result(self):
        msgs = self.k.run("print('hello')\nx = 21\nx * 2")
        self.assertEqual(self.text(msgs), "hello\n")
        res = [m for m in msgs if m["type"] == "result"][0]
        self.assertEqual(res["data"]["text/plain"], "42")
        self.assertEqual(msgs[-1]["status"], "ok")

    def test_c_level_output_captured(self):
        msgs = self.k.run("import os\nos.write(1, b'raw-fd\\n')")
        self.assertIn("raw-fd", self.text(msgs))

    def test_error_traceback(self):
        msgs = self.k.run("1/0")
        err = [m for m in msgs if m["type"] == "error"][0]
        self.assertEqual(err["ename"], "ZeroDivisionError")
        self.assertEqual(msgs[-1]["status"], "error")

    def test_state_persists_and_variables(self):
        self.k.run("data = [1, 2, 3]\nname = 'py'")
        vs = self.k.collect(self.k.send("variables"))[-1]["vars"]
        by = {v["name"]: v for v in vs}
        self.assertEqual(by["data"]["shape"], "3")
        self.assertEqual(by["name"]["value"], "'py'")

    def test_variables_preview_is_bounded_for_huge_objects(self):
        self.k.run("huge = list(range(2_000_000))\nlong_text = 'x' * 1_000_000")
        t = time.time()
        vs = {v["name"]: v for v in self.k.collect(self.k.send("variables"))[-1]["vars"]}
        self.assertLess(time.time() - t, 1.0)
        self.assertLess(len(vs["huge"]["value"]), 400)
        self.assertLess(len(vs["long_text"]["value"]), 400)
        self.assertEqual(vs["huge"]["shape"], "2000000")

    def test_background_output_keeps_the_cell_id(self):
        signal.alarm(10)  # fail instead of hanging if the late output never arrives
        try:
            rid = self.k.send("execute", code="import threading, time\nthreading.Thread(target=lambda: (time.sleep(0.4), print('late-output'))).start()")
            self.k.collect(rid)
            self.k.collect(self.k.send("variables"))  # another command runs before the thread prints
            while True:
                m = json.loads(self.k.p.stdout.readline())
                if m.get("type") == "stream" and "late-output" in m.get("text", ""):
                    self.assertEqual(m["id"], rid)
                    break
        finally:
            signal.alarm(0)

    def test_table_for_list(self):
        self.k.run("rows = list(range(10))")
        t = self.k.collect(self.k.send("table", name="rows", offset=2, limit=3))[-1]
        self.assertEqual(t["total"], 10)
        self.assertEqual([r[1] for r in t["rows"]], ["2", "3", "4"])

    def test_input_request(self):
        rid = self.k.send("execute", code="v = input('name? ')\nprint('hi', v)")
        msgs = self.k.collect(rid)
        self.assertEqual(msgs[-1]["type"], "input_request")
        self.assertEqual(msgs[-1]["prompt"], "name? ")
        self.k.p.stdin.write(json.dumps({"cmd": "input_reply", "value": "ada"}) + "\n")
        self.k.p.stdin.flush()
        rest = self.k.collect(rid)
        self.assertIn("hi ada", self.text(rest))

    def test_completion(self):
        self.k.run("import math")
        items = self.k.collect(self.k.send("complete", code="math.sq", cursor=7))[-1]["items"]
        self.assertIn("sqrt", [i["label"] for i in items])

    def test_interrupt(self):
        rid = self.k.send("execute", code="import time\nwhile True: time.sleep(0.05)")
        time.sleep(0.5)
        self.k.p.send_signal(signal.SIGINT)
        msgs = self.k.collect(rid)
        self.assertTrue(any(m["type"] == "error" and m["ename"] == "KeyboardInterrupt" for m in msgs))
        # still alive afterwards
        self.assertEqual(self.k.run("1+1")[-1]["status"], "ok")


class InterruptFileTest(unittest.TestCase):
    """Windows has no SIGINT for child processes: the IDE creates PYTECHIE_INTERRUPT_FILE instead."""

    def test_interrupt_file(self):
        import tempfile
        path = os.path.join(tempfile.mkdtemp(), "interrupt")
        k = Kernel(env={**os.environ, "PYTECHIE_INTERRUPT_FILE": path})
        try:
            rid = k.send("execute", code="import time\nwhile True: time.sleep(0.05)")
            time.sleep(0.4)
            open(path, "w").close()
            msgs = k.collect(rid)
            self.assertTrue(any(m["type"] == "error" and m["ename"] == "KeyboardInterrupt" for m in msgs))
            self.assertFalse(os.path.exists(path))  # consumed, so the next run is not interrupted
            self.assertEqual(k.run("2+2")[-1]["status"], "ok")
        finally:
            k.close()


if __name__ == "__main__":
    unittest.main()
