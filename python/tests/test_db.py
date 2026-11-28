"""Tests for pytechie_db.py over its JSON-lines protocol (SQLite only: no drivers or servers needed)."""
import json
import os
import subprocess
import sys
import tempfile
import unittest

WORKER = os.path.join(os.path.dirname(__file__), "..", "pytechie_db.py")


class Worker:
    def __init__(self):
        self.p = subprocess.Popen([sys.executable, "-u", WORKER], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, bufsize=1)
        assert json.loads(self.p.stdout.readline())["result"] == "ready"
        self.n = 0

    def call(self, cmd, **args):
        self.n += 1
        self.p.stdin.write(json.dumps({"id": self.n, "cmd": cmd, "args": args}) + "\n")
        self.p.stdin.flush()
        r = json.loads(self.p.stdout.readline())
        assert r["id"] == self.n, r
        if not r["ok"]:
            raise RuntimeError(r["error"])
        return r["result"]

    def close(self):
        self.p.stdin.close()
        self.p.wait(5)
        self.p.stdout.close()
        self.p.stderr.close()


class DbWorkerTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory()
        cls.path = os.path.join(cls.tmp.name, "demo.sqlite")
        cls.w = Worker()
        cls.w.call("demo", family="sqlite", path=cls.path)
        cls.w.call("connect", sid="a", cfg={"family": "sqlite", "file": cls.path, "autoCommit": True})

    @classmethod
    def tearDownClass(cls):
        cls.w.close()
        cls.tmp.cleanup()

    def test_metadata(self):
        w = self.w
        self.assertEqual(w.call("schemas", sid="a"), ["main"])
        names = {o["name"]: o["type"] for o in w.call("objects", sid="a", schema="main")}
        self.assertEqual(names["tracks"], "table")
        self.assertEqual(names["sales_by_country"], "view")
        cols = w.call("columns", sid="a", schema="main", table="tracks")
        self.assertTrue(cols[0]["pk"])
        self.assertIn("(genre_id) → genres(id)", [f["def"] for f in w.call("details", sid="a", schema="main", table="tracks")["fks"]])
        self.assertIn("CREATE TABLE albums", w.call("ddl", sid="a", schema="main", name="albums", kind="table"))

    def test_execute_limits_and_errors(self):
        r = self.w.call("execute", sid="a", statements=["select * from tracks", "select nope from tracks", "select 1"], limit=5)["results"]
        self.assertEqual((r[0]["rowcount"], r[0]["truncated"]), (5, True))
        self.assertIn("no such column", r[1]["error"])
        self.assertEqual(len(r), 2)  # a failing statement stops the script

    def test_grid_edits_are_atomic(self):
        w = self.w
        w.call("execute", sid="a", statements=["create table kv (k text, v int)", "insert into kv values ('a', 1), ('b', 2)"], limit=0)
        data = w.call("table_data", sid="a", schema="main", table="kv", where="", order="k", limit=10, offset=0, kind="table")
        self.assertEqual(data["keys"], ["__rowid__"])  # no primary key: SQLite rowid becomes the key
        self.assertTrue(data["editable"])
        rid = data["rows"][0][0]
        w.call("apply_edits", sid="a", schema="main", table="kv", edits=[{"op": "update", "key": {"__rowid__": rid}, "values": {"v": 10}}])
        with self.assertRaises(RuntimeError):  # the second statement fails → the first one is rolled back too
            w.call("apply_edits", sid="a", schema="main", table="kv", edits=[{"op": "update", "key": {"__rowid__": rid}, "values": {"v": 99}}, {"op": "insert", "values": {"missing": 1}}])
        rows = w.call("execute", sid="a", statements=["select v from kv order by k"], limit=10)["results"][0]["rows"]
        self.assertEqual(rows, [[10], [2]])

    def test_read_only_and_transactions(self):
        w = self.w
        w.call("connect", sid="ro", cfg={"family": "sqlite", "file": self.path, "readOnly": True})
        self.assertIn("Read-only", w.call("execute", sid="ro", statements=["delete from genres"], limit=0)["results"][0]["error"])
        w.call("tx", sid="a", op="manual")
        w.call("execute", sid="a", statements=["update genres set name = 'X' where id = 2"], limit=0)
        w.call("tx", sid="a", op="rollback")
        self.assertEqual(w.call("tx", sid="a", op="auto")["autocommit"], True)
        self.assertEqual(w.call("execute", sid="a", statements=["select name from genres where id = 2"], limit=1)["results"][0]["rows"], [["Jazz"]])

    def test_export_import_round_trip(self):
        w = self.w
        out = os.path.join(self.tmp.name, "genres.csv")
        w.call("export", sid="a", schema="main", table="genres", format="csv", path=out)
        r = w.call("import_csv", sid="a", schema="main", table="genres_copy", path=out, create=True, header=True)
        self.assertEqual(r["rows"], 8)
        res = w.call("execute", sid="a", statements=["select count(*), typeof(id) from genres_copy"], limit=1)["results"][0]["rows"]
        self.assertEqual(res, [[8, "integer"]])


if __name__ == "__main__":
    unittest.main()
