#!/usr/bin/env python3
"""PyTechie database worker.

One process holds every open connection of the Database tool window. Requests arrive as JSON
lines on stdin ({"id", "cmd", "args"}) and are answered on a private copy of stdout, so driver
output printed to stdout can never corrupt the protocol. Each request runs on a worker thread;
a per-connection lock serialises statements while `cancel` can interrupt a running one.

Drivers are imported lazily (they live in PyTechie's private driver environment); SQLite works
with the standard library alone.
"""
import csv
import datetime
import decimal
import importlib
import importlib.metadata
import importlib.util
import itertools
import json
import math
import os
import random
import re
import shlex
import sys
import threading
import time
import traceback
import uuid
from concurrent.futures import ThreadPoolExecutor

_out = os.fdopen(os.dup(1), "w", buffering=1, encoding="utf-8")
sys.stdout = sys.stderr
_out_lock = threading.Lock()
MAX_CELL = 20000


def send(obj):
    line = json.dumps(obj, default=str)
    with _out_lock:
        _out.write(line + "\n")
        _out.flush()


def cell(v):
    """Convert a driver value to something JSON can carry, keeping numbers numeric."""
    if v is None or isinstance(v, bool):
        return v
    if isinstance(v, str):
        return v if len(v) <= MAX_CELL else v[:MAX_CELL] + "…"
    if isinstance(v, int):
        return v if abs(v) < 2 ** 53 else str(v)
    if isinstance(v, float):
        return v if math.isfinite(v) else str(v)
    if isinstance(v, decimal.Decimal):
        return str(v)
    if isinstance(v, datetime.datetime):
        return v.isoformat(sep=" ")
    if isinstance(v, (datetime.date, datetime.time)):
        return v.isoformat()
    if isinstance(v, datetime.timedelta):
        return str(v)
    if isinstance(v, (bytes, bytearray, memoryview)):
        b = bytes(v)
        return "0x" + b[:64].hex() + ("…" if len(b) > 64 else "")
    if isinstance(v, uuid.UUID):
        return str(v)
    if isinstance(v, (dict, list, tuple, set)):
        try:
            return json.dumps(v if not isinstance(v, set) else sorted(v, key=str), default=str)[:MAX_CELL]
        except Exception:
            return str(v)[:MAX_CELL]
    return str(v)[:MAX_CELL]


def ms(t0):
    return round((time.time() - t0) * 1000)


def err_text(e):
    return ("%s: %s" % (type(e).__name__, e)).strip()[:4000]


READ_RE = re.compile(r"^\s*(select|with|show|explain|describe|desc|pragma|values|table|use|set\s+search_path)\b", re.I)


def strip_comments(sql):
    return re.sub(r"^(\s*(--[^\n]*\n|/\*.*?\*/))*", "", sql, flags=re.S)


class Adapter:
    """DB-API based adapter; metadata comes from INFORMATION_SCHEMA unless a family overrides it."""

    family = "generic"
    quote_char = '"'
    pstyle = "qmark"
    editable = True
    explain_prefix = "EXPLAIN "
    rowid_expr = None
    text_type, int_type, float_type = "TEXT", "BIGINT", "DOUBLE PRECISION"

    def __init__(self, cfg, password):
        self.cfg = cfg
        self.password = password or None
        self.props = {k: v for k, v in (cfg.get("props") or {}).items() if v not in (None, "")}
        self.autocommit = cfg.get("autoCommit", True) is not False
        self.read_only = bool(cfg.get("readOnly"))
        self.lock = threading.RLock()
        self.meta_lock = threading.RLock()
        self.con = None
        self._meta = None

    # ---- connection
    @property
    def host(self):
        return self.cfg.get("host") or "localhost"

    @property
    def port(self):
        return self.cfg.get("port")

    @property
    def user(self):
        return self.cfg.get("user") or None

    @property
    def database(self):
        return self.cfg.get("database") or None

    def connect_raw(self, meta=False):
        raise NotImplementedError

    def open(self):
        self.con = self.connect_raw(False)
        if self.cfg.get("startup"):
            for st in [s for s in self.cfg["startup"].split(";") if s.strip()]:
                self.run(st, 0)

    @property
    def mcon(self):
        """Separate connection for introspection: browsing never joins or aborts the user's transaction."""
        if self._meta is None:
            try:
                self._meta = self.connect_raw(True)
            except Exception:
                self._meta = self.con
        return self._meta

    def close(self):
        for c in {id(self.con): self.con, id(self._meta): self._meta}.values():
            try:
                if c is not None:
                    c.close()
            except Exception:
                pass

    def version(self):
        try:
            rows = self.meta_query("select version()")
            return str(rows[0][0]) if rows else ""
        except Exception:
            return ""

    # ---- helpers
    def q(self, name):
        c = self.quote_char
        return c + str(name).replace(c, c * 2) + c

    def qual(self, schema, name):
        return "%s.%s" % (self.q(schema), self.q(name)) if schema else self.q(name)

    def lit(self, s):
        return "'" + str(s).replace("'", "''") + "'"

    def ph(self, i):
        return {"qmark": "?", "format": "%s", "numeric": ":%d" % (i + 1)}[self.pstyle]

    def type_name(self, d):
        t = getattr(d, "type_display", None) or (d[1] if len(d) > 1 else None)
        if t is None:
            return ""
        return t if isinstance(t, str) else getattr(t, "__name__", str(t))

    def _query(self, con, sql, params=None):
        cur = con.cursor()
        try:
            if params is None:
                cur.execute(sql)
            else:
                cur.execute(sql, params)
            return cur.fetchall() if cur.description else []
        finally:
            try:
                cur.close()
            except Exception:
                pass

    def meta_query(self, sql, params=None):
        with self.meta_lock:
            return self._query(self.mcon, sql, params)

    def is_read(self, sql):
        return bool(READ_RE.match(strip_comments(sql)))

    # ---- execution
    def run(self, sql, limit):
        t0 = time.time()
        cur = self.con.cursor()
        try:
            cur.execute(sql)
            return self._result(cur, limit, t0)
        finally:
            try:
                cur.close()
            except Exception:
                pass

    def _result(self, cur, limit, t0):
        if cur.description:
            cols = [{"name": str(d[0]), "type": self.type_name(d)} for d in cur.description]
            rows = cur.fetchmany(limit + 1) if limit else cur.fetchall()
            truncated = bool(limit) and len(rows) > limit
            rows = rows[:limit] if limit else rows
            return {"columns": cols, "rows": [[cell(v) for v in r] for r in rows], "truncated": truncated, "rowcount": len(rows), "ms": ms(t0)}
        rc = getattr(cur, "rowcount", -1)
        return {"columns": [], "rows": [], "rowcount": rc if isinstance(rc, int) else -1, "ms": ms(t0)}

    def explain(self, sql, analyze=False):
        return self.run(("EXPLAIN ANALYZE " if analyze else self.explain_prefix) + sql, 2000)

    def commit(self):
        self.con.commit()

    def rollback(self):
        self.con.rollback()

    def _set_ac(self, on):
        c = self.con
        a = getattr(c, "autocommit", None)
        if callable(a):
            a(on)
        else:
            c.autocommit = on

    def set_autocommit(self, on):
        if on and not self.autocommit:
            self.commit()  # leaving manual mode commits the open transaction (the UI says so)
        self._set_ac(on)
        self.autocommit = on

    def cancel(self):
        for m in ("interrupt", "cancel"):
            f = getattr(self.con, m, None)
            if callable(f):
                f()
                return True
        raise RuntimeError("This driver cannot cancel a running statement")

    # ---- metadata (INFORMATION_SCHEMA)
    def schemas(self):
        return [r[0] for r in self.meta_query("SELECT SCHEMA_NAME FROM INFORMATION_SCHEMA.SCHEMATA ORDER BY 1")]

    def objects(self, schema):
        rows = self.meta_query("SELECT TABLE_NAME, TABLE_TYPE FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_SCHEMA = %s ORDER BY 1" % self.lit(schema))
        out = [{"name": r[0], "type": "view" if "VIEW" in str(r[1]).upper() else "table"} for r in rows]
        try:
            rows = self.meta_query("SELECT ROUTINE_NAME, ROUTINE_TYPE FROM INFORMATION_SCHEMA.ROUTINES WHERE ROUTINE_SCHEMA = %s ORDER BY 1" % self.lit(schema))
            out += [{"name": r[0], "type": "routine", "detail": str(r[1]).lower()} for r in rows]
        except Exception:
            pass
        return out

    def primary_key(self, schema, table):
        try:
            rows = self.meta_query(
                "SELECT K.COLUMN_NAME FROM INFORMATION_SCHEMA.TABLE_CONSTRAINTS C JOIN INFORMATION_SCHEMA.KEY_COLUMN_USAGE K "
                "ON C.CONSTRAINT_NAME = K.CONSTRAINT_NAME AND C.TABLE_SCHEMA = K.TABLE_SCHEMA AND C.TABLE_NAME = K.TABLE_NAME "
                "WHERE C.CONSTRAINT_TYPE = 'PRIMARY KEY' AND C.TABLE_SCHEMA = %s AND C.TABLE_NAME = %s ORDER BY K.ORDINAL_POSITION" % (self.lit(schema), self.lit(table))
            )
            return [r[0] for r in rows]
        except Exception:
            return []

    def columns(self, schema, table):
        rows = self.meta_query(
            "SELECT COLUMN_NAME, DATA_TYPE, IS_NULLABLE, COLUMN_DEFAULT FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = %s AND TABLE_NAME = %s ORDER BY ORDINAL_POSITION"
            % (self.lit(schema), self.lit(table))
        )
        pk = set(self.primary_key(schema, table))
        return [{"name": r[0], "type": str(r[1]), "nullable": str(r[2]).upper() in ("YES", "Y", "TRUE", "1"), "default": cell(r[3]), "pk": r[0] in pk} for r in rows]

    def details(self, schema, table):
        return {"keys": [], "indexes": [], "fks": []}

    def ddl(self, schema, name, kind):
        cols = self.columns(schema, name)
        if not cols:
            raise RuntimeError("No DDL available for %s" % name)
        lines = ["  %s %s%s%s" % (self.q(c["name"]), c["type"], "" if c["nullable"] else " NOT NULL", " DEFAULT %s" % c["default"] if c["default"] not in (None, "") else "") for c in cols]
        pk = [c["name"] for c in cols if c["pk"]]
        if pk:
            lines.append("  PRIMARY KEY (%s)" % ", ".join(self.q(c) for c in pk))
        return "CREATE TABLE %s (\n%s\n);" % (self.qual(schema, name), ",\n".join(lines))

    # ---- table editor
    def page_sql(self, qual, where, order, limit, offset, cols="*"):
        sql = "SELECT %s FROM %s" % (cols, qual)
        if where:
            sql += " WHERE " + where
        if order:
            sql += " ORDER BY " + order
        return sql + " LIMIT %d OFFSET %d" % (int(limit), int(offset))

    def count(self, qual, where):
        with self.lock:
            r = self._query(self.con, "SELECT COUNT(*) FROM %s%s" % (qual, " WHERE " + where if where else ""))
        return int(r[0][0]) if r else None

    def table_data(self, schema, table, where, order, limit, offset, kind):
        cols = self.columns(schema, table)
        keys = [c["name"] for c in cols if c["pk"]]
        qual = self.qual(schema, table)
        select = "*"
        if not keys and kind == "table" and self.rowid_expr:
            select = "%s AS %s, *" % (self.rowid_expr, self.q("__rowid__"))
            keys = ["__rowid__"]
        with self.lock:
            res = self.run(self.page_sql(qual, where, order, limit, offset, select), limit)
        try:
            total = self.count(qual, where)
        except Exception:
            total = None
        res.update({"keys": keys, "total": total, "editable": self.editable and bool(keys) and not self.read_only and kind == "table", "columnInfo": cols})
        return res

    def _key_expr(self, k):
        return self.rowid_expr if k == "__rowid__" else self.q(k)

    def begin_batch(self):
        if self.autocommit:
            self._set_ac(False)

    def end_batch(self, ok):
        if self.autocommit:
            try:
                self.commit() if ok else self.rollback()
            finally:
                self._set_ac(True)

    def _cursor(self):
        return self.con.cursor()

    def _exec(self, cur, sql, params):
        cur.execute(sql, params)
        return max(getattr(cur, "rowcount", 0) or 0, 0)

    def apply_edits(self, schema, table, edits):
        """Submit grid edits in one transaction (rolled back as a whole when any statement fails)."""
        qual = self.qual(schema, table)
        with self.lock:
            self.begin_batch()
            ok = False
            n = 0
            try:
                cur = self._cursor()
                for e in edits:
                    params = []

                    def P(v):
                        params.append(v)
                        return self.ph(len(params) - 1)

                    vals = list((e.get("values") or {}).items())
                    keys = list((e.get("key") or {}).items())

                    def where():
                        return " AND ".join("%s IS NULL" % self._key_expr(k) if v is None else "%s = %s" % (self._key_expr(k), P(v)) for k, v in keys)

                    if e["op"] == "update":
                        sets = ", ".join("%s = %s" % (self.q(k), P(v)) for k, v in vals)
                        sql = "UPDATE %s SET %s WHERE %s" % (qual, sets, where())
                    elif e["op"] == "insert":
                        if vals:
                            cols = ", ".join(self.q(k) for k, _ in vals)
                            sql = "INSERT INTO %s (%s) VALUES (%s)" % (qual, cols, ", ".join(P(v) for _, v in vals))
                        else:
                            sql = "INSERT INTO %s DEFAULT VALUES" % qual
                    elif e["op"] == "delete":
                        sql = "DELETE FROM %s WHERE %s" % (qual, where())
                    else:
                        continue
                    n += self._exec(cur, sql, params)
                ok = True
                return {"affected": n}
            finally:
                self.end_batch(ok)

    # ---- import / export
    def execute_many(self, sql, rows):
        with self.lock:
            self.begin_batch()
            ok = False
            try:
                self._cursor().executemany(sql, rows)
                ok = True
            finally:
                self.end_batch(ok)

    def stream(self, sql):
        """Yields the column names, then row batches (for exports and dumps)."""
        with self.lock:
            cur = self.con.cursor()
            cur.execute(sql)
            yield [str(d[0]) for d in cur.description or []]
            while True:
                rows = cur.fetchmany(1000)
                if not rows:
                    break
                yield rows


# ======================================================================== SQLite
class Sqlite(Adapter):
    family = "sqlite"
    explain_prefix = "EXPLAIN QUERY PLAN "
    rowid_expr = "rowid"
    text_type, int_type, float_type = "TEXT", "INTEGER", "REAL"

    def connect_raw(self, meta=False):
        import pathlib
        import sqlite3

        f = self.cfg.get("file") or ":memory:"
        if f == ":memory:":
            if meta:
                return self.con
            con = sqlite3.connect(":memory:", check_same_thread=False)
        else:
            mode = "ro" if (self.read_only or meta) else "rwc"
            con = sqlite3.connect(pathlib.Path(f).expanduser().resolve().as_uri() + "?mode=" + mode, uri=True, check_same_thread=False, timeout=10)
        con.isolation_level = None if (meta or self.autocommit) else "DEFERRED"
        return con

    def version(self):
        return "SQLite " + self.meta_query("select sqlite_version()")[0][0]

    def _set_ac(self, on):
        self.con.isolation_level = None if on else "DEFERRED"

    def begin_batch(self):
        if self.autocommit:
            self.con.execute("BEGIN")

    def end_batch(self, ok):
        if self.autocommit:
            self.con.execute("COMMIT" if ok else "ROLLBACK")

    def commit(self):
        if self.con.in_transaction:
            self.con.commit()

    def schemas(self):
        return [r[1] for r in self.meta_query("PRAGMA database_list") if r[1] != "temp"]

    def objects(self, schema):
        rows = self.meta_query("SELECT name, type FROM %s.sqlite_master WHERE type IN ('table','view') AND name NOT LIKE 'sqlite_%%' ORDER BY type, name" % self.q(schema))
        return [{"name": r[0], "type": r[1]} for r in rows]

    def columns(self, schema, table):
        rows = self.meta_query("PRAGMA %s.table_info(%s)" % (self.q(schema), self.q(table)))
        return [{"name": r[1], "type": r[2] or "", "nullable": not r[3], "default": r[4], "pk": bool(r[5])} for r in rows]

    def details(self, schema, table):
        s = self.q(schema)
        idx = []
        for r in self.meta_query("PRAGMA %s.index_list(%s)" % (s, self.q(table))):
            cols = [c[2] for c in self.meta_query("PRAGMA %s.index_info(%s)" % (s, self.q(r[1])))]
            idx.append({"name": r[1], "def": "%s(%s)" % ("UNIQUE " if r[2] else "", ", ".join(cols))})
        fks = [{"name": "fk_%s_%s" % (table, r[3]), "def": "(%s) → %s(%s)" % (r[3], r[2], r[4])} for r in self.meta_query("PRAGMA %s.foreign_key_list(%s)" % (s, self.q(table)))]
        pk = [c["name"] for c in self.columns(schema, table) if c["pk"]]
        return {"keys": [{"name": "pk", "def": "PRIMARY KEY (%s)" % ", ".join(pk)}] if pk else [], "indexes": idx, "fks": fks}

    def ddl(self, schema, name, kind):
        rows = self.meta_query("SELECT sql FROM %s.sqlite_master WHERE tbl_name = ? AND sql IS NOT NULL ORDER BY type DESC" % self.q(schema), [name])
        if not rows:
            raise RuntimeError("No DDL for %s" % name)
        return ";\n\n".join(r[0] for r in rows) + ";"

    def cancel(self):
        self.con.interrupt()
        return True


# ======================================================================== DuckDB
class Duck(Adapter):
    family = "duckdb"
    text_type, int_type, float_type = "VARCHAR", "BIGINT", "DOUBLE"

    def connect_raw(self, meta=False):
        import duckdb

        if meta:
            return self.con.cursor()  # a duplicate connection to the same database instance (separate transaction)
        return duckdb.connect(os.path.expanduser(self.cfg.get("file") or ":memory:"), read_only=self.read_only)

    def open(self):
        super().open()
        if not self.autocommit:
            self.con.execute("BEGIN TRANSACTION")

    def _query(self, con, sql, params=None):
        r = con.execute(sql, params) if params is not None else con.execute(sql)
        return r.fetchall() if r.description else []

    def run(self, sql, limit):
        t0 = time.time()
        return self._result(self.con.execute(sql), limit, t0)

    def version(self):
        return "DuckDB " + str(self.meta_query("select version()")[0][0])

    def set_autocommit(self, on):
        if on and not self.autocommit:
            self.con.execute("COMMIT")
        elif not on and self.autocommit:
            self.con.execute("BEGIN TRANSACTION")
        self.autocommit = on

    def commit(self):
        self.con.execute("COMMIT")
        if not self.autocommit:
            self.con.execute("BEGIN TRANSACTION")

    def rollback(self):
        self.con.execute("ROLLBACK")
        if not self.autocommit:
            self.con.execute("BEGIN TRANSACTION")

    def begin_batch(self):
        if self.autocommit:
            self.con.execute("BEGIN TRANSACTION")

    def end_batch(self, ok):
        if self.autocommit:
            self.con.execute("COMMIT" if ok else "ROLLBACK")

    def _cursor(self):
        return self.con

    def _exec(self, cur, sql, params):
        r = self.con.execute(sql, params)
        try:
            return int(r.fetchone()[0])
        except Exception:
            return 0

    def schemas(self):
        return [r[0] for r in self.meta_query("SELECT schema_name FROM information_schema.schemata WHERE catalog_name = current_database() ORDER BY 1")]

    def primary_key(self, schema, table):
        try:
            rows = self.meta_query("SELECT unnest(constraint_column_names) FROM duckdb_constraints() WHERE schema_name = ? AND table_name = ? AND constraint_type = 'PRIMARY KEY'", [schema, table])
            return [r[0] for r in rows]
        except Exception:
            return []

    def ddl(self, schema, name, kind):
        rows = self.meta_query("SELECT sql FROM duckdb_tables() WHERE schema_name = ? AND table_name = ? UNION ALL SELECT sql FROM duckdb_views() WHERE schema_name = ? AND view_name = ?", [schema, name, schema, name])
        if rows and rows[0][0]:
            return rows[0][0]
        return Adapter.ddl(self, schema, name, kind)

    def cancel(self):
        self.con.interrupt()
        return True

    def stream(self, sql):
        with self.lock:
            r = self.con.execute(sql)
            yield [str(d[0]) for d in r.description or []]
            while True:
                rows = r.fetchmany(1000)
                if not rows:
                    break
                yield rows


# ======================================================================== PostgreSQL family
class Pg(Adapter):
    family = "postgres"
    pstyle = "format"

    def connect_raw(self, meta=False):
        kw = {"host": self.host, "port": int(self.port or 5432), "dbname": self.database or "postgres", "user": self.user, "password": self.password, "connect_timeout": 10, "application_name": "PyTechie"}
        if self.cfg.get("sslMode"):
            kw["sslmode"] = self.cfg["sslMode"]
        kw.update(self.props)
        kw = {k: v for k, v in kw.items() if v not in (None, "")}
        try:
            import psycopg

            con = psycopg.connect(autocommit=True if meta else self.autocommit, **kw)
        except ImportError:
            try:
                import psycopg2
            except ImportError:
                raise ModuleNotFoundError("No module named 'psycopg'") from None  # name the driver PyTechie installs

            con = psycopg2.connect(**kw)
            con.autocommit = True if meta else self.autocommit
        if meta or self.read_only:
            cur = con.cursor()
            cur.execute("SET default_transaction_read_only = on")
            cur.close()
            if not con.autocommit:
                con.commit()
        return con

    def schemas(self):
        return [r[0] for r in self.meta_query("SELECT nspname FROM pg_namespace WHERE nspname !~ '^pg_' AND nspname <> 'information_schema' ORDER BY nspname")]

    def objects(self, schema):
        out = Adapter.objects(self, schema)
        try:
            out += [{"name": r[0], "type": "matview"} for r in self.meta_query("SELECT matviewname FROM pg_matviews WHERE schemaname = %s ORDER BY 1" % self.lit(schema))]
        except Exception:
            pass
        return out

    def columns(self, schema, table):
        try:
            rows = self.meta_query(
                "SELECT a.attname, format_type(a.atttypid, a.atttypmod), NOT a.attnotnull, pg_get_expr(d.adbin, d.adrelid), "
                "COALESCE((SELECT TRUE FROM pg_index i WHERE i.indrelid = c.oid AND i.indisprimary AND a.attnum = ANY(i.indkey) LIMIT 1), FALSE) "
                "FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid JOIN pg_namespace n ON n.oid = c.relnamespace "
                "LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum "
                "WHERE n.nspname = %s AND c.relname = %s AND a.attnum > 0 AND NOT a.attisdropped ORDER BY a.attnum" % (self.lit(schema), self.lit(table))
            )
            return [{"name": r[0], "type": r[1], "nullable": bool(r[2]), "default": r[3], "pk": bool(r[4])} for r in rows]
        except Exception:
            return Adapter.columns(self, schema, table)

    def details(self, schema, table):
        out = {"keys": [], "indexes": [], "fks": []}
        try:
            for name, kind, d in self.meta_query(
                "SELECT c.conname, c.contype, pg_get_constraintdef(c.oid) FROM pg_constraint c JOIN pg_class t ON t.oid = c.conrelid "
                "JOIN pg_namespace n ON n.oid = t.relnamespace WHERE n.nspname = %s AND t.relname = %s ORDER BY 1" % (self.lit(schema), self.lit(table))
            ):
                (out["fks"] if kind == "f" else out["keys"]).append({"name": name, "def": d})
            names = {k["name"] for k in out["keys"]}
            out["indexes"] = [{"name": r[0], "def": r[1]} for r in self.meta_query("SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = %s AND tablename = %s ORDER BY 1" % (self.lit(schema), self.lit(table))) if r[0] not in names]
        except Exception:
            pass
        return out

    def ddl(self, schema, name, kind):
        rel = self.lit("%s.%s" % (self.q(schema), self.q(name)))
        if kind in ("view", "matview"):
            d = self.meta_query("SELECT pg_get_viewdef(%s::regclass, true)" % rel)[0][0]
            return "CREATE %s %s AS\n%s" % ("MATERIALIZED VIEW" if kind == "matview" else "OR REPLACE VIEW", self.qual(schema, name), d)
        if kind == "routine":
            rows = self.meta_query("SELECT pg_get_functiondef(p.oid) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = %s AND p.proname = %s" % (self.lit(schema), self.lit(name)))
            return "\n\n".join(r[0] for r in rows)
        cols = self.columns(schema, name)
        det = self.details(schema, name)
        lines = ["  %s %s%s%s" % (self.q(c["name"]), c["type"], " DEFAULT %s" % c["default"] if c["default"] else "", "" if c["nullable"] else " NOT NULL") for c in cols]
        lines += ["  CONSTRAINT %s %s" % (self.q(k["name"]), k["def"]) for k in det["keys"] + det["fks"]]
        out = "CREATE TABLE %s (\n%s\n);" % (self.qual(schema, name), ",\n".join(lines))
        for i in det["indexes"]:
            out += "\n\n%s;" % i["def"]
        return out

    def cancel(self):
        f = getattr(self.con, "cancel_safe", None) or getattr(self.con, "cancel", None)
        f()
        return True

    def version(self):
        return str(self.meta_query("select version()")[0][0]).split(" on ")[0]


# ======================================================================== MySQL family
class My(Adapter):
    family = "mysql"
    pstyle = "format"
    quote_char = "`"
    text_type, int_type, float_type = "TEXT", "BIGINT", "DOUBLE"

    def lit(self, s):
        return "'" + str(s).replace("\\", "\\\\").replace("'", "''") + "'"

    def connect_raw(self, meta=False):
        import pymysql

        kw = {"host": self.host, "port": int(self.port or 3306), "user": self.user, "password": self.password or "", "database": self.database, "charset": "utf8mb4", "connect_timeout": 10, "autocommit": True if meta else self.autocommit}
        mode = self.cfg.get("sslMode")
        if mode and mode != "disable":
            import ssl

            ctx = ssl.create_default_context()
            # same meaning as libpq sslmode: require/prefer = encrypted but unverified; verify-* = verified
            if mode in ("require", "prefer"):
                ctx.check_hostname = False
                ctx.verify_mode = ssl.CERT_NONE
            kw["ssl"] = ctx
        kw.update(self.props)
        con = pymysql.connect(**{k: v for k, v in kw.items() if v is not None})
        if meta or self.read_only:
            with con.cursor() as c:
                c.execute("SET SESSION TRANSACTION READ ONLY")
        return con

    def version(self):
        return "MySQL " + str(self.meta_query("select version()")[0][0])

    def schemas(self):
        return [r[0] for r in self.meta_query("SELECT SCHEMA_NAME FROM INFORMATION_SCHEMA.SCHEMATA WHERE SCHEMA_NAME NOT IN ('information_schema','performance_schema','mysql','sys') ORDER BY 1")]

    def columns(self, schema, table):
        rows = self.meta_query("SELECT COLUMN_NAME, COLUMN_TYPE, IS_NULLABLE, COLUMN_DEFAULT, COLUMN_KEY FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = %s AND TABLE_NAME = %s ORDER BY ORDINAL_POSITION" % (self.lit(schema), self.lit(table)))
        return [{"name": r[0], "type": r[1], "nullable": r[2] == "YES", "default": cell(r[3]), "pk": r[4] == "PRI"} for r in rows]

    def details(self, schema, table):
        s, t = self.lit(schema), self.lit(table)
        idx = [{"name": r[0], "def": "%s(%s)" % ("" if int(r[2]) else "UNIQUE ", r[1])} for r in self.meta_query("SELECT INDEX_NAME, GROUP_CONCAT(COLUMN_NAME ORDER BY SEQ_IN_INDEX), MAX(NON_UNIQUE) FROM INFORMATION_SCHEMA.STATISTICS WHERE TABLE_SCHEMA = %s AND TABLE_NAME = %s GROUP BY INDEX_NAME" % (s, t))]
        fks = [{"name": r[0], "def": "(%s) → %s.%s(%s)" % (r[1], r[2], r[3], r[4])} for r in self.meta_query("SELECT CONSTRAINT_NAME, COLUMN_NAME, REFERENCED_TABLE_SCHEMA, REFERENCED_TABLE_NAME, REFERENCED_COLUMN_NAME FROM INFORMATION_SCHEMA.KEY_COLUMN_USAGE WHERE TABLE_SCHEMA = %s AND TABLE_NAME = %s AND REFERENCED_TABLE_NAME IS NOT NULL" % (s, t))]
        return {"keys": [i for i in idx if i["name"] == "PRIMARY"], "indexes": [i for i in idx if i["name"] != "PRIMARY"], "fks": fks}

    def ddl(self, schema, name, kind):
        q = self.qual(schema, name)
        if kind == "view":
            return self.meta_query("SHOW CREATE VIEW " + q)[0][1] + ";"
        if kind == "routine":
            for k in ("PROCEDURE", "FUNCTION"):
                try:
                    return self.meta_query("SHOW CREATE %s %s" % (k, q))[0][2] + ";"
                except Exception:
                    continue
        return self.meta_query("SHOW CREATE TABLE " + q)[0][1] + ";"

    def type_name(self, d):
        try:
            from pymysql.constants import FIELD_TYPE

            names = {v: k for k, v in vars(FIELD_TYPE).items() if not k.startswith("_")}
            return names.get(d[1], str(d[1]))
        except Exception:
            return str(d[1])

    def cancel(self):
        killer = self.connect_raw(True)
        try:
            with killer.cursor() as c:
                c.execute("KILL QUERY %d" % self.con.thread_id())
        finally:
            killer.close()
        return True


# ======================================================================== SQL Server family
class Ms(Adapter):
    family = "mssql"
    pstyle = "format"
    text_type, int_type, float_type = "NVARCHAR(MAX)", "BIGINT", "FLOAT"

    def q(self, name):
        return "[" + str(name).replace("]", "]]") + "]"

    def connect_raw(self, meta=False):
        import pymssql

        kw = {"server": self.host, "port": str(self.port or 1433), "user": self.user, "password": self.password, "database": self.database or "master", "login_timeout": 10, "autocommit": True if meta else self.autocommit, "appname": "PyTechie"}
        kw.update(self.props)
        return pymssql.connect(**{k: v for k, v in kw.items() if v not in (None, "")})

    def version(self):
        return str(self.meta_query("SELECT @@VERSION")[0][0]).split("\n")[0]

    def schemas(self):
        return [r[0] for r in self.meta_query("SELECT s.name FROM sys.schemas s WHERE s.name NOT IN ('guest','INFORMATION_SCHEMA','sys') AND s.name NOT LIKE 'db[_]%' ORDER BY s.name")]

    def ddl(self, schema, name, kind):
        if kind in ("view", "routine"):
            r = self.meta_query("SELECT OBJECT_DEFINITION(OBJECT_ID(%s))" % self.lit("%s.%s" % (self.q(schema), self.q(name))))
            if r and r[0][0]:
                return r[0][0]
        return Adapter.ddl(self, schema, name, kind)

    def page_sql(self, qual, where, order, limit, offset, cols="*"):
        sql = "SELECT %s FROM %s" % (cols, qual)
        if where:
            sql += " WHERE " + where
        return sql + " ORDER BY %s OFFSET %d ROWS FETCH NEXT %d ROWS ONLY" % (order or "(SELECT NULL)", int(offset), int(limit))

    def explain(self, sql, analyze=False):
        self._query(self.con, "SET SHOWPLAN_TEXT ON")
        try:
            return self.run(sql, 2000)
        finally:
            self._query(self.con, "SET SHOWPLAN_TEXT OFF")

    def cancel(self):
        self.con._conn.cancel()
        return True


# ======================================================================== Oracle
class Ora(Adapter):
    family = "oracle"
    pstyle = "numeric"
    text_type, int_type, float_type = "VARCHAR2(4000)", "NUMBER(19)", "BINARY_DOUBLE"

    def connect_raw(self, meta=False):
        import oracledb

        dsn = self.cfg.get("url") or "%s:%s/%s" % (self.host, self.port or 1521, self.database or "FREEPDB1")
        con = oracledb.connect(user=self.user, password=self.password, dsn=dsn, **self.props)
        con.autocommit = True if meta else self.autocommit
        return con

    def version(self):
        return "Oracle " + str(self.mcon.version)

    def schemas(self):
        return [r[0] for r in self.meta_query("SELECT username FROM all_users ORDER BY username")]

    def objects(self, schema):
        types = {"TABLE": "table", "VIEW": "view", "MATERIALIZED VIEW": "matview"}
        rows = self.meta_query("SELECT object_name, object_type FROM all_objects WHERE owner = %s AND object_type IN ('TABLE','VIEW','MATERIALIZED VIEW','PROCEDURE','FUNCTION','PACKAGE') ORDER BY object_name" % self.lit(schema))
        return [{"name": r[0], "type": types.get(r[1], "routine"), "detail": r[1].lower()} for r in rows]

    def columns(self, schema, table):
        pk = {r[0] for r in self.meta_query("SELECT cc.column_name FROM all_constraints k JOIN all_cons_columns cc ON cc.owner = k.owner AND cc.constraint_name = k.constraint_name WHERE k.owner = %s AND k.table_name = %s AND k.constraint_type = 'P'" % (self.lit(schema), self.lit(table)))}
        rows = self.meta_query("SELECT column_name, data_type || CASE WHEN data_type IN ('VARCHAR2','NVARCHAR2','CHAR','RAW') THEN '(' || data_length || ')' END, nullable, data_default FROM all_tab_columns WHERE owner = %s AND table_name = %s ORDER BY column_id" % (self.lit(schema), self.lit(table)))
        return [{"name": r[0], "type": r[1], "nullable": r[2] == "Y", "default": (r[3] or "").strip() or None, "pk": r[0] in pk} for r in rows]

    def ddl(self, schema, name, kind):
        t = {"view": "VIEW", "matview": "MATERIALIZED_VIEW", "routine": "PROCEDURE"}.get(kind, "TABLE")
        v = self.meta_query("SELECT dbms_metadata.get_ddl(%s, %s, %s) FROM dual" % (self.lit(t), self.lit(name), self.lit(schema)))[0][0]
        return v.read() if hasattr(v, "read") else str(v)

    def page_sql(self, qual, where, order, limit, offset, cols="*"):
        sql = "SELECT %s FROM %s" % (cols, qual)
        if where:
            sql += " WHERE " + where
        if order:
            sql += " ORDER BY " + order
        return sql + " OFFSET %d ROWS FETCH NEXT %d ROWS ONLY" % (int(offset), int(limit))

    def explain(self, sql, analyze=False):
        self._query(self.con, "EXPLAIN PLAN FOR " + sql)
        return self.run("SELECT plan_table_output FROM TABLE(dbms_xplan.display())", 2000)


# ======================================================================== ClickHouse
class Ch(Adapter):
    family = "clickhouse"
    quote_char = "`"
    editable = False

    def lit(self, s):
        return "'" + str(s).replace("\\", "\\\\").replace("'", "\\'") + "'"

    def connect_raw(self, meta=False):
        if meta:
            return self.con
        import clickhouse_connect

        return clickhouse_connect.get_client(host=self.host, port=int(self.port or 8123), username=self.user or "default", password=self.password or "", database=self.database or "default", secure=self.cfg.get("sslMode") in ("require", "verify-full"), **self.props)

    def meta_query(self, sql, params=None):
        with self.meta_lock:
            return self.con.query(sql).result_rows

    def version(self):
        return "ClickHouse " + str(self.meta_query("SELECT version()")[0][0])

    def run(self, sql, limit):
        t0 = time.time()
        if self.is_read(sql) or re.match(r"\s*exists\b", sql, re.I):
            settings = {"max_result_rows": limit + 1, "result_overflow_mode": "break"} if limit else {}
            r = self.con.query(sql, settings=settings)
            rows = r.result_rows
            truncated = bool(limit) and len(rows) > limit
            rows = rows[:limit] if limit else rows
            return {"columns": [{"name": n, "type": getattr(t, "name", str(t))} for n, t in zip(r.column_names, r.column_types)], "rows": [[cell(v) for v in row] for row in rows], "truncated": truncated, "rowcount": len(rows), "ms": ms(t0)}
        self.con.command(sql)
        return {"columns": [], "rows": [], "rowcount": -1, "ms": ms(t0)}

    def commit(self):
        pass

    def rollback(self):
        pass

    def set_autocommit(self, on):
        self.autocommit = True

    def schemas(self):
        return [r[0] for r in self.meta_query("SELECT name FROM system.databases ORDER BY name")]

    def objects(self, schema):
        return [{"name": r[0], "type": "view" if "View" in r[1] else "table", "detail": r[1]} for r in self.meta_query("SELECT name, engine FROM system.tables WHERE database = %s ORDER BY name" % self.lit(schema))]

    def columns(self, schema, table):
        rows = self.meta_query("SELECT name, type, default_expression, is_in_primary_key FROM system.columns WHERE database = %s AND table = %s ORDER BY position" % (self.lit(schema), self.lit(table)))
        return [{"name": r[0], "type": r[1], "nullable": r[1].startswith("Nullable("), "default": r[2] or None, "pk": bool(r[3])} for r in rows]

    def ddl(self, schema, name, kind):
        return self.meta_query("SHOW CREATE TABLE " + self.qual(schema, name))[0][0]

    def count(self, qual, where):
        return int(self.meta_query("SELECT count() FROM %s%s" % (qual, " WHERE " + where if where else ""))[0][0])

    def cancel(self):
        raise RuntimeError("Cancel is not supported for ClickHouse over HTTP")

    def stream(self, sql):
        res = self.run(sql, 0)
        yield [c["name"] for c in res["columns"]]
        yield res["rows"]


# ======================================================================== INFORMATION_SCHEMA families
class Snowflake(Adapter):
    family = "snowflake"
    pstyle = "format"

    def connect_raw(self, meta=False):
        import snowflake.connector

        kw = {"account": self.host, "user": self.user, "password": self.password, "database": self.database, "login_timeout": 30, "autocommit": True if meta else self.autocommit, "application": "PyTechie"}
        kw.update(self.props)
        return snowflake.connector.connect(**{k: v for k, v in kw.items() if v not in (None, "")})

    def version(self):
        return "Snowflake " + str(self.meta_query("SELECT CURRENT_VERSION()")[0][0])

    def ddl(self, schema, name, kind):
        t = {"view": "view", "routine": "procedure"}.get(kind, "table")
        return self.meta_query("SELECT GET_DDL(%s, %s)" % (self.lit(t), self.lit("%s.%s" % (self.q(schema), self.q(name)))))[0][0]


class Trino(Adapter):
    family = "trino"
    editable = False

    def connect_raw(self, meta=False):
        import trino

        auth = trino.auth.BasicAuthentication(self.user, self.password) if self.password else None
        kw = {"host": self.host, "port": int(self.port or 8080), "user": self.user or "pytechie", "catalog": self.database, "http_scheme": "https" if self.cfg.get("sslMode") or auth else "http", "auth": auth}
        kw.update(self.props)
        return trino.dbapi.connect(**{k: v for k, v in kw.items() if v not in (None, "")})

    def version(self):
        return "Trino " + str(self.meta_query("SELECT version()")[0][0])

    def ddl(self, schema, name, kind):
        return self.meta_query("SHOW CREATE %s %s" % ("VIEW" if kind == "view" else "TABLE", self.qual(schema, name)))[0][0]

    def commit(self):
        pass

    def rollback(self):
        pass


class Databricks(Adapter):
    family = "databricks"
    quote_char = "`"
    editable = False

    def connect_raw(self, meta=False):
        from databricks import sql

        kw = {"server_hostname": self.host, "http_path": self.props.get("httpPath"), "access_token": self.password, "catalog": self.database}
        kw.update({k: v for k, v in self.props.items() if k != "httpPath"})
        return sql.connect(**{k: v for k, v in kw.items() if v not in (None, "")})

    def version(self):
        return "Databricks SQL"

    def ddl(self, schema, name, kind):
        return self.meta_query("SHOW CREATE TABLE " + self.qual(schema, name))[0][0]

    def commit(self):
        pass

    def rollback(self):
        pass


class Vertica(Adapter):
    family = "vertica"
    pstyle = "format"

    def connect_raw(self, meta=False):
        import vertica_python

        kw = {"host": self.host, "port": int(self.port or 5433), "user": self.user, "password": self.password, "database": self.database, "autocommit": True if meta else self.autocommit}
        kw.update(self.props)
        return vertica_python.connect(**{k: v for k, v in kw.items() if v not in (None, "")})

    def schemas(self):
        return [r[0] for r in self.meta_query("SELECT schema_name FROM v_catalog.schemata WHERE NOT is_system_schema ORDER BY 1")]

    def objects(self, schema):
        s = self.lit(schema)
        return [{"name": r[0], "type": r[1]} for r in self.meta_query("SELECT table_name, 'table' FROM v_catalog.tables WHERE table_schema = %s UNION ALL SELECT table_name, 'view' FROM v_catalog.views WHERE table_schema = %s ORDER BY 1" % (s, s))]

    def primary_key(self, schema, table):
        return [r[0] for r in self.meta_query("SELECT column_name FROM v_catalog.primary_keys WHERE table_schema = %s AND table_name = %s ORDER BY ordinal_position" % (self.lit(schema), self.lit(table)))]


class Db2(Adapter):
    family = "db2"

    def connect_raw(self, meta=False):
        import ibm_db_dbi

        dsn = "DATABASE=%s;HOSTNAME=%s;PORT=%s;PROTOCOL=TCPIP;UID=%s;PWD=%s;" % (self.database or "", self.host, self.port or 50000, self.user or "", self.password or "")
        con = ibm_db_dbi.connect(dsn, "", "")
        con.set_autocommit(True if meta else self.autocommit)
        return con

    def _set_ac(self, on):
        self.con.set_autocommit(on)

    def schemas(self):
        return [r[0].strip() for r in self.meta_query("SELECT schemaname FROM syscat.schemata ORDER BY 1")]

    def objects(self, schema):
        return [{"name": r[0], "type": "view" if r[1] == "V" else "table"} for r in self.meta_query("SELECT tabname, type FROM syscat.tables WHERE tabschema = %s ORDER BY 1" % self.lit(schema))]

    def columns(self, schema, table):
        rows = self.meta_query("SELECT colname, typename, nulls, default, keyseq FROM syscat.columns WHERE tabschema = %s AND tabname = %s ORDER BY colno" % (self.lit(schema), self.lit(table)))
        return [{"name": r[0], "type": r[1].strip(), "nullable": r[2] == "Y", "default": r[3], "pk": r[4] is not None} for r in rows]

    def page_sql(self, qual, where, order, limit, offset, cols="*"):
        sql = "SELECT %s FROM %s" % (cols, qual) + (" WHERE " + where if where else "") + (" ORDER BY " + order if order else "")
        return sql + " OFFSET %d ROWS FETCH FIRST %d ROWS ONLY" % (int(offset), int(limit))


class Hana(Adapter):
    family = "hana"

    def connect_raw(self, meta=False):
        from hdbcli import dbapi

        con = dbapi.connect(address=self.host, port=int(self.port or 30015), user=self.user, password=self.password, **self.props)
        con.setautocommit(True if meta else self.autocommit)
        return con

    def _set_ac(self, on):
        self.con.setautocommit(on)

    def schemas(self):
        return [r[0] for r in self.meta_query("SELECT schema_name FROM sys.schemas ORDER BY 1")]

    def objects(self, schema):
        s = self.lit(schema)
        return [{"name": r[0], "type": r[1]} for r in self.meta_query("SELECT table_name, 'table' FROM sys.tables WHERE schema_name = %s UNION ALL SELECT view_name, 'view' FROM sys.views WHERE schema_name = %s ORDER BY 1" % (s, s))]

    def columns(self, schema, table):
        pk = {r[0] for r in self.meta_query("SELECT column_name FROM sys.constraints WHERE schema_name = %s AND table_name = %s AND is_primary_key = 'TRUE'" % (self.lit(schema), self.lit(table)))}
        rows = self.meta_query("SELECT column_name, data_type_name, is_nullable, default_value FROM sys.table_columns WHERE schema_name = %s AND table_name = %s ORDER BY position" % (self.lit(schema), self.lit(table)))
        return [{"name": r[0], "type": r[1], "nullable": r[2] == "TRUE", "default": r[3], "pk": r[0] in pk} for r in rows]


class Teradata(Adapter):
    family = "teradata"

    def connect_raw(self, meta=False):
        import teradatasql

        kw = {"host": self.host, "user": self.user, "password": self.password, "database": self.database, "dbs_port": str(self.port or 1025)}
        kw.update(self.props)
        return teradatasql.connect(**{k: v for k, v in kw.items() if v not in (None, "")})

    def schemas(self):
        return [r[0].strip() for r in self.meta_query("SELECT DatabaseName FROM DBC.DatabasesV ORDER BY 1")]

    def objects(self, schema):
        return [{"name": r[0].strip(), "type": "view" if r[1].strip() == "V" else "table"} for r in self.meta_query("SELECT TableName, TableKind FROM DBC.TablesV WHERE DatabaseName = %s AND TableKind IN ('T','V','O') ORDER BY 1" % self.lit(schema))]

    def columns(self, schema, table):
        rows = self.meta_query("SELECT ColumnName, ColumnType, Nullable, DefaultValue FROM DBC.ColumnsV WHERE DatabaseName = %s AND TableName = %s ORDER BY ColumnId" % (self.lit(schema), self.lit(table)))
        return [{"name": r[0].strip(), "type": (r[1] or "").strip(), "nullable": r[2] == "Y", "default": r[3], "pk": False} for r in rows]

    def page_sql(self, qual, where, order, limit, offset, cols="*"):
        sql = "SELECT %s FROM %s" % (cols, qual) + (" WHERE " + where if where else "")
        return sql + " QUALIFY ROW_NUMBER() OVER (ORDER BY %s) BETWEEN %d AND %d" % (order or "1", int(offset) + 1, int(offset) + int(limit))


class Firebird(Adapter):
    family = "firebird"

    def connect_raw(self, meta=False):
        from firebird.driver import connect

        return connect("%s/%s:%s" % (self.host, self.port or 3050, self.database or ""), user=self.user, password=self.password)

    def qual(self, schema, name):
        return self.q(name)

    def schemas(self):
        return ["(default)"]

    def objects(self, schema):
        return [{"name": r[0].strip(), "type": "view" if r[1] is not None else "table"} for r in self.meta_query("SELECT rdb$relation_name, rdb$view_blr FROM rdb$relations WHERE COALESCE(rdb$system_flag, 0) = 0 ORDER BY 1")]

    def columns(self, schema, table):
        rows = self.meta_query("SELECT rf.rdb$field_name, f.rdb$field_type, rf.rdb$null_flag FROM rdb$relation_fields rf JOIN rdb$fields f ON f.rdb$field_name = rf.rdb$field_source WHERE rf.rdb$relation_name = %s ORDER BY rf.rdb$field_position" % self.lit(table))
        return [{"name": r[0].strip(), "type": str(r[1]), "nullable": not r[2], "default": None, "pk": False} for r in rows]

    def page_sql(self, qual, where, order, limit, offset, cols="*"):
        return "SELECT FIRST %d SKIP %d %s FROM %s" % (int(limit), int(offset), cols, qual) + (" WHERE " + where if where else "") + (" ORDER BY " + order if order else "")


class Exasol(Adapter):
    family = "exasol"
    editable = False

    def connect_raw(self, meta=False):
        if meta:
            return self.con
        import pyexasol

        return pyexasol.connect(dsn="%s:%s" % (self.host, self.port or 8563), user=self.user, password=self.password, schema=self.database or "", autocommit=self.autocommit, **self.props)

    def meta_query(self, sql, params=None):
        with self.meta_lock:
            return self.con.execute(sql).fetchall()

    def run(self, sql, limit):
        t0 = time.time()
        st = self.con.execute(sql)
        if st.result_type == "resultSet":
            rows = st.fetchmany(limit + 1) if limit else st.fetchall()
            truncated = bool(limit) and len(rows) > limit
            rows = rows[:limit] if limit else rows
            return {"columns": [{"name": n, "type": ""} for n in st.column_names()], "rows": [[cell(v) for v in r] for r in rows], "truncated": truncated, "rowcount": len(rows), "ms": ms(t0)}
        return {"columns": [], "rows": [], "rowcount": st.rowcount(), "ms": ms(t0)}

    def schemas(self):
        return [r[0] for r in self.meta_query("SELECT schema_name FROM exa_schemas ORDER BY 1")]

    def objects(self, schema):
        s = self.lit(schema)
        return [{"name": r[0], "type": r[1]} for r in self.meta_query("SELECT table_name, 'table' FROM exa_all_tables WHERE table_schema = %s UNION ALL SELECT view_name, 'view' FROM exa_all_views WHERE view_schema = %s ORDER BY 1" % (s, s))]

    def columns(self, schema, table):
        rows = self.meta_query("SELECT column_name, column_type, column_is_nullable, column_default FROM exa_all_columns WHERE column_schema = %s AND column_table = %s ORDER BY column_ordinal_position" % (self.lit(schema), self.lit(table)))
        return [{"name": r[0], "type": r[1], "nullable": bool(r[2]), "default": r[3], "pk": False} for r in rows]

    def count(self, qual, where):
        return int(self.meta_query("SELECT COUNT(*) FROM %s%s" % (qual, " WHERE " + where if where else ""))[0][0])

    def stream(self, sql):
        res = self.run(sql, 0)
        yield [c["name"] for c in res["columns"]]
        yield res["rows"]


# ======================================================================== BigQuery
class BigQuery(Adapter):
    family = "bigquery"
    quote_char = "`"
    editable = False

    def connect_raw(self, meta=False):
        if meta:
            return self.con
        from google.cloud import bigquery
        from google.cloud.bigquery import dbapi

        self.client = bigquery.Client(project=self.database)
        return dbapi.connect(self.client)

    def version(self):
        return "BigQuery (%s)" % self.client.project

    def schemas(self):
        return sorted(d.dataset_id for d in self.client.list_datasets())

    def objects(self, schema):
        return [{"name": t.table_id, "type": "view" if t.table_type == "VIEW" else "table"} for t in self.client.list_tables(schema)]

    def columns(self, schema, table):
        return [{"name": f.name, "type": f.field_type, "nullable": f.mode != "REQUIRED", "default": None, "pk": False} for f in self.client.get_table("%s.%s" % (schema, table)).schema]

    def ddl(self, schema, name, kind):
        r = self.meta_query("SELECT ddl FROM %s.INFORMATION_SCHEMA.TABLES WHERE table_name = %s" % (self.q(schema), self.lit(name)))
        return r[0][0] if r else Adapter.ddl(self, schema, name, kind)

    def commit(self):
        pass

    def rollback(self):
        pass


# ======================================================================== Cassandra
class Cassandra(Adapter):
    family = "cassandra"
    editable = False

    def connect_raw(self, meta=False):
        if meta:
            return self.con
        from cassandra.auth import PlainTextAuthProvider
        from cassandra.cluster import Cluster
        from cassandra.query import tuple_factory

        auth = PlainTextAuthProvider(self.user, self.password) if self.user else None
        self.cluster = Cluster([self.host], port=int(self.port or 9042), auth_provider=auth, connect_timeout=10)
        session = self.cluster.connect(self.database or None)
        session.row_factory = tuple_factory
        return session

    def meta_query(self, sql, params=None):
        with self.meta_lock:
            return list(self.con.execute(sql, params))

    def version(self):
        return "Cassandra " + str(self.meta_query("SELECT release_version FROM system.local")[0][0])

    def run(self, sql, limit):
        t0 = time.time()
        rs = self.con.execute(sql)
        names = list(rs.column_names or [])
        types = [getattr(t, "typename", str(t)) for t in (rs.column_types or [])]
        rows = list(itertools.islice(rs, limit + 1 if limit else None))
        truncated = bool(limit) and len(rows) > limit
        rows = rows[:limit] if limit else rows
        return {"columns": [{"name": n, "type": t} for n, t in itertools.zip_longest(names, types, fillvalue="")], "rows": [[cell(v) for v in r] for r in rows], "truncated": truncated, "rowcount": len(rows), "ms": ms(t0)}

    def commit(self):
        pass

    def rollback(self):
        pass

    def set_autocommit(self, on):
        self.autocommit = True

    def schemas(self):
        return sorted(r[0] for r in self.meta_query("SELECT keyspace_name FROM system_schema.keyspaces"))

    def objects(self, schema):
        t = [{"name": r[0], "type": "table"} for r in self.meta_query("SELECT table_name FROM system_schema.tables WHERE keyspace_name = %s", [schema])]
        v = [{"name": r[0], "type": "view"} for r in self.meta_query("SELECT view_name FROM system_schema.views WHERE keyspace_name = %s", [schema])]
        return sorted(t, key=lambda x: x["name"]) + v

    def columns(self, schema, table):
        rows = self.meta_query("SELECT column_name, type, kind FROM system_schema.columns WHERE keyspace_name = %s AND table_name = %s", [schema, table])
        order = {"partition_key": 0, "clustering": 1, "static": 2, "regular": 3}
        rows = sorted(rows, key=lambda r: (order.get(r[2], 4), r[0]))
        return [{"name": r[0], "type": r[1], "nullable": r[2] == "regular", "default": None, "pk": r[2] in ("partition_key", "clustering")} for r in rows]

    def table_data(self, schema, table, where, order, limit, offset, kind):
        sql = "SELECT * FROM %s%s LIMIT %d" % (self.qual(schema, table), " WHERE " + where + " ALLOW FILTERING" if where else "", int(limit) + int(offset))
        res = self.run(sql, limit + offset)
        res["rows"] = res["rows"][offset:]
        res.update({"keys": [], "total": None, "editable": False, "columnInfo": self.columns(schema, table)})
        return res

    def cancel(self):
        raise RuntimeError("Cancel is not supported for Cassandra")

    def close(self):
        try:
            self.cluster.shutdown()
        except Exception:
            pass

    def stream(self, sql):
        res = self.run(sql, 0)
        yield [c["name"] for c in res["columns"]]
        yield res["rows"]


# ======================================================================== MongoDB
def relaxed_json(s):
    """JSON, Extended JSON, or the common mongo-shell shorthand (unquoted keys, single quotes, ObjectId(...))."""
    try:
        from bson import json_util

        loads = json_util.loads
    except ImportError:
        loads = json.loads
    s = (s or "").strip()
    if not s:
        return None
    try:
        return loads(s)
    except Exception:
        pass
    t = re.sub(r'ObjectId\(\s*["\']([0-9a-fA-F]{24})["\']\s*\)', r'{"$oid": "\1"}', s)
    t = re.sub(r'ISODate\(\s*["\']([^"\']+)["\']\s*\)', r'{"$date": "\1"}', t)
    t = re.sub(r"'((?:[^'\\]|\\.)*)'", lambda m: json.dumps(m.group(1)), t)
    t = re.sub(r'(?<=[{,\s])([A-Za-z_$][\w$]*)\s*:', r'"\1":', t)
    return loads(t)


def split_args(s):
    """Split a JS-ish argument list on top-level commas."""
    parts, depth, cur, quote = [], 0, "", None
    for ch in s:
        if quote:
            cur += ch
            if ch == quote and not cur.endswith("\\" + quote):
                quote = None
            continue
        if ch in "\"'":
            quote = ch
        elif ch in "{[(":
            depth += 1
        elif ch in "}])":
            depth -= 1
        elif ch == "," and depth == 0:
            parts.append(cur)
            cur = ""
            continue
        cur += ch
    if cur.strip():
        parts.append(cur)
    return parts


def parse_calls(expr):
    """`a.b(x).c(y)` → [('a.b', 'x'), ('c', 'y')] with balanced parentheses and quotes."""
    calls, i, n, name = [], 0, len(expr), ""
    while i < n:
        ch = expr[i]
        if ch == "(":
            depth, j, quote = 1, i + 1, None
            while j < n and depth:
                c = expr[j]
                if quote:
                    if c == quote and expr[j - 1] != "\\":
                        quote = None
                elif c in "\"'":
                    quote = c
                elif c == "(":
                    depth += 1
                elif c == ")":
                    depth -= 1
                j += 1
            calls.append((name.strip().lstrip("."), expr[i + 1:j - 1]))
            name = ""
            i = j
        else:
            name += ch
            i += 1
    if name.strip().strip(";"):
        calls.append((name.strip().strip(";").lstrip("."), None))
    return calls


class Mongo(Adapter):
    family = "mongo"
    MUTATING = {"insertOne", "insertMany", "updateOne", "updateMany", "deleteOne", "deleteMany", "replaceOne", "drop", "createIndex", "dropIndex", "renameCollection", "findOneAndUpdate", "findOneAndDelete"}

    def connect_raw(self, meta=False):
        if meta:
            return self.con
        import pymongo

        if self.cfg.get("url"):
            client = pymongo.MongoClient(self.cfg["url"], serverSelectionTimeoutMS=10000, appname="PyTechie")
        else:
            kw = {"host": self.host, "port": int(self.port or 27017), "username": self.user, "password": self.password, "authSource": self.props.get("authSource"), "serverSelectionTimeoutMS": 10000, "appname": "PyTechie"}
            if self.cfg.get("sslMode") in ("require", "verify-full"):
                kw["tls"] = True
            client = pymongo.MongoClient(**{k: v for k, v in kw.items() if v not in (None, "")})
        client.admin.command("ping")
        self.db = self.database or "test"
        return client

    def version(self):
        return "MongoDB " + self.con.server_info().get("version", "")

    def commit(self):
        pass

    def rollback(self):
        pass

    def set_autocommit(self, on):
        self.autocommit = True

    def cancel(self):
        raise RuntimeError("Cancel is not supported for MongoDB")

    def schemas(self):
        return self.con.list_database_names()

    def objects(self, schema):
        return [{"name": c, "type": "collection"} for c in sorted(self.con[schema].list_collection_names())]

    def columns(self, schema, table):
        fields = {}
        for doc in self.con[schema][table].find().limit(50):
            for k, v in doc.items():
                fields.setdefault(k, set()).add(type(v).__name__)
        return [{"name": k, "type": "|".join(sorted(t)), "nullable": True, "default": None, "pk": k == "_id"} for k, t in fields.items()]

    def ddl(self, schema, name, kind):
        return "// indexes of %s.%s\n%s" % (schema, name, json.dumps(self.con[schema][name].index_information(), indent=2, default=str))

    def _docs(self, docs, limit, t0):
        docs = list(itertools.islice(docs, limit + 1 if limit else None))
        truncated = bool(limit) and len(docs) > limit
        docs = docs[:limit] if limit else docs
        cols = []
        for d in docs:
            for k in d.keys() if isinstance(d, dict) else ["value"]:
                if k not in cols:
                    cols.append(k)
        try:
            from bson import json_util

            dump = json_util.dumps
        except ImportError:

            def dump(v):
                return json.dumps(v, default=str)

        def conv(v):
            return dump(v) if isinstance(v, (dict, list)) else cell(v)

        rows = [[conv(d.get(c)) if isinstance(d, dict) else conv(d) for c in cols] for d in docs]
        return {"columns": [{"name": c, "type": ""} for c in cols], "rows": rows, "truncated": truncated, "rowcount": len(rows), "ms": ms(t0)}

    def is_read(self, sql):
        return not any(("." + m + "(") in sql for m in self.MUTATING)

    def run(self, sql, limit):
        t0 = time.time()
        s = sql.strip().rstrip(";")
        m = re.match(r"^use\s+(\S+)$", s)
        if m:
            self.db = m.group(1)
            return {"columns": [], "rows": [], "rowcount": 0, "ms": ms(t0), "message": "switched to db %s" % self.db}
        if s in ("show dbs", "show databases"):
            return self._docs([{"name": n} for n in self.con.list_database_names()], limit, t0)
        if s in ("show collections", "db.getCollectionNames()"):
            return self._docs([{"name": n} for n in sorted(self.con[self.db].list_collection_names())], limit, t0)
        if not s.startswith("db."):
            raise ValueError('Use mongo shell syntax, e.g. db.users.find({"age": {"$gt": 30}}).limit(10)')
        calls = parse_calls(s[3:])
        if not calls:
            raise ValueError("Nothing to run")
        target, args = calls[0]
        db = self.con[self.db]
        if "." not in target:
            if target == "runCommand":
                return self._docs([db.command(relaxed_json(args))], limit, t0)
            if target == "stats":
                return self._docs([db.command("dbstats")], limit, t0)
            raise ValueError("Unsupported database command: %s" % target)
        coll_name, method = target.rsplit(".", 1)
        gm = re.match(r'getCollection\(\s*["\'](.+)["\']\s*\)', coll_name)
        coll = db[gm.group(1) if gm else coll_name]
        a = [relaxed_json(x) for x in split_args(args or "")]
        if method == "find":
            cur = coll.find(a[0] if a else {}, a[1] if len(a) > 1 else None)
            for name, arg in calls[1:]:
                if name == "limit":
                    cur = cur.limit(int(arg))
                elif name == "skip":
                    cur = cur.skip(int(arg))
                elif name == "sort":
                    cur = cur.sort(list(relaxed_json(arg).items()))
            return self._docs(cur, limit, t0)
        if method == "findOne":
            d = coll.find_one(a[0] if a else {}, a[1] if len(a) > 1 else None)
            return self._docs([d] if d else [], limit, t0)
        if method == "aggregate":
            return self._docs(coll.aggregate(a[0] if a else []), limit, t0)
        if method in ("countDocuments", "count"):
            return self._docs([{"count": coll.count_documents(a[0] if a else {})}], limit, t0)
        if method == "distinct":
            return self._docs([{"value": v} for v in coll.distinct(a[0], a[1] if len(a) > 1 else None)], limit, t0)
        if method == "getIndexes":
            return self._docs([dict(v, name=k) for k, v in coll.index_information().items()], limit, t0)
        if method == "insertOne":
            r = coll.insert_one(a[0])
            return {"columns": [], "rows": [], "rowcount": 1, "ms": ms(t0), "message": "inserted %s" % r.inserted_id}
        if method == "insertMany":
            return {"columns": [], "rows": [], "rowcount": len(coll.insert_many(a[0]).inserted_ids), "ms": ms(t0)}
        if method in ("updateOne", "updateMany", "replaceOne"):
            f = {"updateOne": coll.update_one, "updateMany": coll.update_many, "replaceOne": coll.replace_one}[method]
            return {"columns": [], "rows": [], "rowcount": f(a[0], a[1]).modified_count, "ms": ms(t0)}
        if method in ("deleteOne", "deleteMany"):
            r = (coll.delete_one if method == "deleteOne" else coll.delete_many)(a[0] if a else {})
            return {"columns": [], "rows": [], "rowcount": r.deleted_count, "ms": ms(t0)}
        if method == "drop":
            coll.drop()
            return {"columns": [], "rows": [], "rowcount": 0, "ms": ms(t0)}
        if method == "createIndex":
            return {"columns": [], "rows": [], "rowcount": 0, "ms": ms(t0), "message": "created index %s" % coll.create_index(list(a[0].items()))}
        raise ValueError("Unsupported collection method: %s" % method)

    def explain(self, sql, analyze=False):
        raise RuntimeError("Explain is not available for MongoDB consoles")

    def table_data(self, schema, table, where, order, limit, offset, kind):
        t0 = time.time()
        coll = self.con[schema][table]
        flt = relaxed_json(where) if where else {}
        cur = coll.find(flt or {})
        if order:
            cur = cur.sort(list(relaxed_json(order).items()))
        res = self._docs(cur.skip(int(offset)).limit(int(limit)), limit, t0)
        names = [c["name"] for c in res["columns"]]
        if "_id" in names and names[0] != "_id":
            i = names.index("_id")
            res["columns"].insert(0, res["columns"].pop(i))
            for r in res["rows"]:
                r.insert(0, r.pop(i))
        res.update({"keys": ["_id"], "total": coll.count_documents(flt or {}), "editable": not self.read_only, "columnInfo": self.columns(schema, table)})
        return res

    def _id(self, v):
        try:
            from bson import ObjectId

            if isinstance(v, str) and re.fullmatch(r"[0-9a-fA-F]{24}", v):
                return ObjectId(v)
            if isinstance(v, str) and v.startswith("{"):
                return relaxed_json(v)
        except ImportError:
            pass
        return v

    def _val(self, v):
        if isinstance(v, str):
            try:
                return relaxed_json(v)
            except Exception:
                return v
        return v

    def apply_edits(self, schema, table, edits):
        coll = self.con[schema][table]
        n = 0
        for e in edits:
            if e["op"] == "update":
                n += coll.update_one({"_id": self._id(e["key"]["_id"])}, {"$set": {k: self._val(v) for k, v in e["values"].items()}}).modified_count
            elif e["op"] == "insert":
                coll.insert_one({k: self._val(v) for k, v in e["values"].items() if k != "_id" or v})
                n += 1
            elif e["op"] == "delete":
                n += coll.delete_one({"_id": self._id(e["key"]["_id"])}).deleted_count
        return {"affected": n}

    def stream(self, sql):
        res = self.run(sql, 0)
        yield [c["name"] for c in res["columns"]]
        yield res["rows"]


# ======================================================================== Redis
class Redis(Adapter):
    family = "redis"
    editable = False
    READ = {"get", "mget", "hget", "hgetall", "hkeys", "hvals", "hlen", "lrange", "llen", "smembers", "scard", "zrange", "zrangebyscore", "zcard", "scan", "keys", "type", "ttl", "pttl", "info", "exists", "strlen", "xrange", "xlen", "dbsize", "ping", "select", "sismember", "zscore", "object", "memory"}

    def connect_raw(self, meta=False):
        if meta:
            return self.con
        import redis

        kw = {"host": self.host, "port": int(self.port or 6379), "db": int(self.database or 0), "username": self.user, "password": self.password, "socket_timeout": 15, "decode_responses": True, "ssl": self.cfg.get("sslMode") in ("require", "verify-full")}
        self._kw = {k: v for k, v in kw.items() if v not in (None, "")}
        self._clients = {}
        r = redis.Redis(**self._kw)
        r.ping()
        return r

    def version(self):
        return "Redis " + str(self.con.info().get("redis_version", ""))

    def is_read(self, sql):
        parts = shlex.split(sql)
        return bool(parts) and parts[0].lower() in self.READ

    def _client(self, schema):
        import redis

        idx = int(str(schema).replace("db", "") or 0)
        if idx not in self._clients:
            self._clients[idx] = redis.Redis(**dict(self._kw, db=idx))
        return self._clients[idx]

    def run(self, sql, limit):
        t0 = time.time()
        parts = shlex.split(sql)
        if not parts:
            raise ValueError("Empty command")
        res = self.con.execute_command(*parts)
        if isinstance(res, dict):
            rows, cols = [[cell(k), cell(v)] for k, v in res.items()], ["field", "value"]
        elif isinstance(res, (list, tuple, set)):
            rows, cols = [[i, cell(v)] for i, v in enumerate(res)], ["#", "value"]
        else:
            rows, cols = [[cell(res)]], ["result"]
        truncated = bool(limit) and len(rows) > limit
        rows = rows[:limit] if limit else rows
        return {"columns": [{"name": c, "type": ""} for c in cols], "rows": rows, "truncated": truncated, "rowcount": len(rows), "ms": ms(t0)}

    def commit(self):
        pass

    def rollback(self):
        pass

    def set_autocommit(self, on):
        self.autocommit = True

    def cancel(self):
        raise RuntimeError("Cancel is not supported for Redis")

    def schemas(self):
        dbs = {"db%d" % int(self.database or 0)} | set(self.con.info("keyspace").keys())
        return sorted(dbs, key=lambda d: int(d[2:]))

    def objects(self, schema):
        c = self._client(schema)
        keys = sorted(itertools.islice(c.scan_iter(count=500), 2000))
        p = c.pipeline()
        for k in keys:
            p.type(k)
        types = p.execute() if keys else []
        return [{"name": k, "type": "key", "detail": t} for k, t in zip(keys, types)]

    def columns(self, schema, table):
        return []

    def ddl(self, schema, name, kind):
        c = self._client(schema)
        return "# %s  type=%s  ttl=%s" % (name, c.type(name), c.ttl(name))

    def table_data(self, schema, table, where, order, limit, offset, kind):
        t0 = time.time()
        c = self._client(schema)
        t = c.type(table)
        if t == "string":
            cols, rows = ["value"], [[c.get(table)]]
        elif t == "hash":
            cols, rows = ["field", "value"], [[k, v] for k, v in sorted(c.hgetall(table).items())][offset:offset + limit]
        elif t == "list":
            cols, rows = ["index", "value"], [[i + offset, v] for i, v in enumerate(c.lrange(table, offset, offset + limit - 1))]
        elif t == "set":
            cols, rows = ["member"], [[m] for m in sorted(c.smembers(table))][offset:offset + limit]
        elif t == "zset":
            cols, rows = ["member", "score"], [[m, s] for m, s in c.zrange(table, offset, offset + limit - 1, withscores=True)]
        elif t == "stream":
            cols, rows = ["id", "fields"], [[i, json.dumps(f)] for i, f in c.xrange(table, count=limit)]
        else:
            cols, rows = ["value"], []
        return {"columns": [{"name": x, "type": ""} for x in cols], "rows": [[cell(v) for v in r] for r in rows], "truncated": False, "rowcount": len(rows), "ms": ms(t0), "keys": [], "total": None, "editable": False, "columnInfo": []}

    def stream(self, sql):
        res = self.run(sql, 0)
        yield [c["name"] for c in res["columns"]]
        yield res["rows"]


# ======================================================================== SQLAlchemy
class Sa(Adapter):
    family = "sqlalchemy"

    def connect_raw(self, meta=False):
        import sqlalchemy as sa

        if not getattr(self, "engine", None):
            url = self.cfg.get("url") or ""
            if not url:
                raise ValueError("Enter a SQLAlchemy URL, e.g. postgresql+psycopg://user@host/db")
            self.engine = sa.create_engine(url, **self.props)
            self.pstyle = {"qmark": "qmark", "format": "format", "pyformat": "format", "numeric": "numeric"}.get(self.engine.dialect.paramstyle, "qmark")
        return self.engine.raw_connection()

    def q(self, name):
        return self.engine.dialect.identifier_preparer.quote(str(name))

    def qual(self, schema, name):
        return "%s.%s" % (self.q(schema), self.q(name)) if schema else self.q(name)

    def version(self):
        v = getattr(self.engine.dialect, "server_version_info", None)
        return "%s %s" % (self.engine.dialect.name, ".".join(str(x) for x in v) if v else "")

    def _insp(self):
        import sqlalchemy as sa

        return sa.inspect(self.engine)

    def schemas(self):
        try:
            return self._insp().get_schema_names()
        except NotImplementedError:
            return [""]

    def objects(self, schema):
        i, s = self._insp(), schema or None
        out = [{"name": t, "type": "table"} for t in i.get_table_names(schema=s)]
        try:
            out += [{"name": v, "type": "view"} for v in i.get_view_names(schema=s)]
        except NotImplementedError:
            pass
        return out

    def columns(self, schema, table):
        i, s = self._insp(), schema or None
        pk = set((i.get_pk_constraint(table, schema=s) or {}).get("constrained_columns") or [])
        return [{"name": c["name"], "type": str(c["type"]), "nullable": c.get("nullable", True), "default": c.get("default"), "pk": c["name"] in pk} for c in i.get_columns(table, schema=s)]

    def details(self, schema, table):
        i, s = self._insp(), schema or None
        idx = [{"name": x["name"], "def": "%s(%s)" % ("UNIQUE " if x.get("unique") else "", ", ".join(c for c in x["column_names"] if c))} for x in i.get_indexes(table, schema=s)]
        fks = [{"name": f.get("name") or "fk", "def": "(%s) → %s(%s)" % (", ".join(f["constrained_columns"]), f["referred_table"], ", ".join(f["referred_columns"]))} for f in i.get_foreign_keys(table, schema=s)]
        return {"keys": [], "indexes": idx, "fks": fks}

    def ddl(self, schema, name, kind):
        import sqlalchemy as sa
        from sqlalchemy.schema import CreateTable

        t = sa.Table(name, sa.MetaData(), autoload_with=self.engine, schema=schema or None)
        return str(CreateTable(t).compile(self.engine)).strip() + ";"


FAMILIES = {
    "sqlite": Sqlite, "duckdb": Duck, "postgres": Pg, "mysql": My, "mssql": Ms, "oracle": Ora, "clickhouse": Ch,
    "snowflake": Snowflake, "trino": Trino, "databricks": Databricks, "vertica": Vertica, "db2": Db2, "hana": Hana,
    "teradata": Teradata, "firebird": Firebird, "exasol": Exasol, "bigquery": BigQuery, "cassandra": Cassandra,
    "mongo": Mongo, "redis": Redis, "sqlalchemy": Sa,
}

SESSIONS = {}


def session(sid):
    a = SESSIONS.get(sid)
    if a is None:
        raise RuntimeError("Not connected")
    return a


def make(cfg, password):
    cls = FAMILIES.get(cfg.get("family"))
    if cls is None:
        raise ValueError("Unsupported database type: %s" % cfg.get("family"))
    return cls(cfg, password)


# ======================================================================== export helpers
def sql_literal(v):
    if v is None:
        return "NULL"
    if isinstance(v, bool):
        return "TRUE" if v else "FALSE"
    if isinstance(v, (int, float, decimal.Decimal)):
        return str(v)
    return "'" + str(cell(v)).replace("'", "''") + "'"


def write_export(fh, fmt, cols, batches, table_name):
    if fmt in ("csv", "tsv"):
        w = csv.writer(fh, delimiter="\t" if fmt == "tsv" else ",")
        w.writerow(cols)
        for b in batches:
            w.writerows([[("" if v is None else cell(v)) for v in r] for r in b])
    elif fmt == "json":
        fh.write("[\n")
        first = True
        for b in batches:
            for r in b:
                fh.write(("" if first else ",\n") + json.dumps({c: cell(v) for c, v in zip(cols, r)}, default=str))
                first = False
        fh.write("\n]\n")
    elif fmt == "markdown":
        fh.write("| " + " | ".join(cols) + " |\n|" + "---|" * len(cols) + "\n")
        for b in batches:
            for r in b:
                fh.write("| " + " | ".join(("" if v is None else str(cell(v))).replace("|", "\\|").replace("\n", " ") for v in r) + " |\n")
    elif fmt == "sql":
        for b in batches:
            for r in b:
                fh.write("INSERT INTO %s (%s) VALUES (%s);\n" % (table_name, ", ".join(cols), ", ".join(sql_literal(v) for v in r)))
    else:
        raise ValueError("Unknown export format %s" % fmt)


# ======================================================================== demo database
def build_demo(con):
    """Small original sample schema (a music store) filled with deterministic pseudo-random data."""
    rnd = random.Random(42)
    first = ["Ava", "Liam", "Mia", "Noah", "Zoe", "Ethan", "Iris", "Leo", "Nora", "Omar", "Priya", "Ravi", "Sara", "Tom", "Uma", "Yuki"]
    last = ["Kim", "Patel", "Garcia", "Nguyen", "Okafor", "Silva", "Novak", "Rossi", "Haddad", "Tanaka", "Moreau", "Larsen"]
    countries = ["Canada", "India", "Brazil", "Japan", "Germany", "Kenya", "Spain", "Australia"]
    words = ["Neon", "River", "Echo", "Velvet", "Static", "Paper", "Golden", "Silent", "Electric", "Crimson", "Lunar", "Hollow", "Atlas", "Signal"]
    nouns = ["Dreams", "Lights", "Hearts", "Waves", "Machines", "Gardens", "Cities", "Stars", "Roads", "Mirrors"]
    genres = ["Rock", "Jazz", "Electronic", "Classical", "Hip-Hop", "Folk", "Pop", "Ambient"]
    for s in [
        "CREATE TABLE genres (id INTEGER PRIMARY KEY, name VARCHAR(40) NOT NULL)",
        "CREATE TABLE artists (id INTEGER PRIMARY KEY, name VARCHAR(80) NOT NULL, country VARCHAR(40))",
        "CREATE TABLE albums (id INTEGER PRIMARY KEY, title VARCHAR(120) NOT NULL, artist_id INTEGER NOT NULL REFERENCES artists(id), released INTEGER)",
        "CREATE TABLE tracks (id INTEGER PRIMARY KEY, name VARCHAR(160) NOT NULL, album_id INTEGER REFERENCES albums(id), genre_id INTEGER REFERENCES genres(id), milliseconds INTEGER, unit_price DECIMAL(6,2))",
        "CREATE TABLE customers (id INTEGER PRIMARY KEY, first_name VARCHAR(40), last_name VARCHAR(40), email VARCHAR(120), country VARCHAR(40))",
        "CREATE TABLE invoices (id INTEGER PRIMARY KEY, customer_id INTEGER REFERENCES customers(id), invoice_date DATE, total DECIMAL(10,2))",
        "CREATE TABLE invoice_items (id INTEGER PRIMARY KEY, invoice_id INTEGER REFERENCES invoices(id), track_id INTEGER REFERENCES tracks(id), quantity INTEGER, unit_price DECIMAL(6,2))",
        "CREATE VIEW sales_by_country AS SELECT c.country, COUNT(DISTINCT i.id) AS invoices, SUM(i.total) AS revenue FROM invoices i JOIN customers c ON c.id = i.customer_id GROUP BY c.country",
    ]:
        con.execute(s)
    data = {"genres": [(i + 1, g) for i, g in enumerate(genres)], "artists": [(i + 1, "%s %s" % (rnd.choice(words), rnd.choice(nouns)), rnd.choice(countries)) for i in range(24)]}
    data["albums"] = [(i + 1, "%s %s" % (rnd.choice(words), rnd.choice(nouns)), rnd.randint(1, 24), rnd.randint(1975, 2026)) for i in range(60)]
    data["tracks"] = [(i + 1, "%s %s" % (rnd.choice(words), rnd.choice(nouns)), rnd.randint(1, 60), rnd.randint(1, len(genres)), rnd.randint(120000, 420000), rnd.choice([0.99, 1.29, 1.49])) for i in range(400)]
    data["customers"] = []
    for i in range(80):
        f, l = rnd.choice(first), rnd.choice(last)
        data["customers"].append((i + 1, f, l, "%s.%s%d@example.com" % (f.lower(), l.lower(), i), rnd.choice(countries)))
    data["invoices"], data["invoice_items"] = [], []
    item = 1
    for i in range(300):
        total = 0.0
        for _ in range(rnd.randint(1, 5)):
            t, qn = rnd.randint(1, 400), rnd.randint(1, 3)
            price = data["tracks"][t - 1][5]
            data["invoice_items"].append((item, i + 1, t, qn, price))
            total += price * qn
            item += 1
        d = datetime.date(2024, 1, 1) + datetime.timedelta(days=rnd.randint(0, 1050))
        data["invoices"].append((i + 1, rnd.randint(1, 80), d.isoformat(), round(total, 2)))
    for table in ["genres", "artists", "albums", "tracks", "customers", "invoices", "invoice_items"]:
        rows = data[table]
        con.executemany("INSERT INTO %s VALUES (%s)" % (table, ", ".join("?" * len(rows[0]))), rows)


# ======================================================================== commands
def cmd_ping(a):
    return {"python": sys.version.split()[0], "executable": sys.executable}


def cmd_drivers(a):
    out = {}
    for k in a["kinds"]:
        mod, dist = k["module"], k.get("dist")
        try:
            ok = importlib.util.find_spec(mod.split(".")[0]) is not None and (mod == "sqlite3" or importlib.util.find_spec(mod) is not None)
        except Exception:
            ok = False
        if not ok:
            out[k["kind"]] = None
            continue
        try:
            out[k["kind"]] = importlib.metadata.version(dist) if dist else "built-in"
        except Exception:
            out[k["kind"]] = "installed"
    return out


def cmd_connect(a):
    old = SESSIONS.pop(a["sid"], None)
    if old:
        old.close()
    ad = make(a["cfg"], a.get("password"))
    ad.open()
    SESSIONS[a["sid"]] = ad
    return {"version": ad.version(), "autocommit": ad.autocommit}


def cmd_test(a):
    t0 = time.time()
    ad = make(a["cfg"], a.get("password"))
    try:
        ad.open()
        return {"version": ad.version(), "ms": ms(t0)}
    finally:
        ad.close()


def cmd_disconnect(a):
    ad = SESSIONS.pop(a["sid"], None)
    if ad:
        ad.close()
    return True


def cmd_schemas(a):
    return session(a["sid"]).schemas()


def cmd_objects(a):
    return session(a["sid"]).objects(a["schema"])


def cmd_columns(a):
    return session(a["sid"]).columns(a["schema"], a["table"])


def cmd_details(a):
    return session(a["sid"]).details(a["schema"], a["table"])


def cmd_execute(a):
    ad = session(a["sid"])
    results = []
    with ad.lock:
        for st in a["statements"]:
            if ad.read_only and not ad.is_read(st):
                results.append({"statement": st, "error": "Read-only data source: only queries are allowed (change it in Data Source Properties → Options)."})
                break
            try:
                r = ad.run(st, int(a.get("limit") or 0))
                r["statement"] = st
                results.append(r)
            except Exception as e:
                results.append({"statement": st, "error": err_text(e)})
                break
    return {"results": results, "autocommit": ad.autocommit}


def cmd_explain(a):
    ad = session(a["sid"])
    with ad.lock:
        r = ad.explain(a["sql"], a.get("analyze", False))
    r["statement"] = ("EXPLAIN ANALYZE " if a.get("analyze") else "EXPLAIN ") + a["sql"]
    return r


def cmd_cancel(a):
    return session(a["sid"]).cancel()


def cmd_tx(a):
    ad = session(a["sid"])
    with ad.lock:
        {"commit": ad.commit, "rollback": ad.rollback, "auto": lambda: ad.set_autocommit(True), "manual": lambda: ad.set_autocommit(False)}[a["op"]]()
    return {"autocommit": ad.autocommit}


def cmd_table_data(a):
    return session(a["sid"]).table_data(a["schema"], a["table"], a.get("where") or "", a.get("order") or "", int(a.get("limit") or 500), int(a.get("offset") or 0), a.get("kind") or "table")


def cmd_apply_edits(a):
    ad = session(a["sid"])
    if ad.read_only:
        raise RuntimeError("The data source is read-only")
    return ad.apply_edits(a["schema"], a["table"], a["edits"])


def cmd_ddl(a):
    return session(a["sid"]).ddl(a["schema"], a["name"], a.get("kind") or "table")


def cmd_export(a):
    ad = session(a["sid"])
    sql = a.get("sql") or "SELECT * FROM %s" % ad.qual(a.get("schema"), a["table"])
    name = ad.qual(a.get("schema"), a["table"]) if a.get("table") else "exported"
    gen = ad.stream(sql)
    cols = next(gen)
    with open(a["path"], "w", encoding="utf-8", newline="") as fh:
        write_export(fh, a["format"], cols, gen, name)
    return {"path": a["path"]}


def cmd_dump(a):
    ad = session(a["sid"])
    with open(a["path"], "w", encoding="utf-8") as fh:
        if ad.family == "sqlite":
            with ad.lock:
                for line in ad.con.iterdump():
                    fh.write(line + "\n")
            return {"path": a["path"]}
        for obj in ad.objects(a["schema"]):
            if obj["type"] != "table":
                continue
            try:
                fh.write(ad.ddl(a["schema"], obj["name"], "table").rstrip().rstrip(";") + ";\n\n")
            except Exception as e:
                fh.write("-- DDL unavailable for %s: %s\n" % (obj["name"], err_text(e)))
            gen = ad.stream("SELECT * FROM %s" % ad.qual(a["schema"], obj["name"]))
            cols = next(gen)
            write_export(fh, "sql", [ad.q(c) for c in cols], gen, ad.qual(a["schema"], obj["name"]))
            fh.write("\n")
    return {"path": a["path"]}


def cmd_import_csv(a):
    ad = session(a["sid"])
    if ad.read_only:
        raise RuntimeError("The data source is read-only")
    with open(a["path"], newline="", encoding="utf-8-sig") as fh:
        sample = fh.read(8192)
        fh.seek(0)
        try:
            dialect = csv.Sniffer().sniff(sample, delimiters=",;\t|")
        except csv.Error:
            dialect = csv.excel
        rows = list(csv.reader(fh, dialect))
    if not rows:
        raise ValueError("The file is empty")
    has_header = a.get("header", True)
    header = rows[0] if has_header else ["c%d" % (i + 1) for i in range(len(rows[0]))]
    data = rows[1:] if has_header else rows
    header = [re.sub(r"\W+", "_", h.strip()) or "c%d" % (i + 1) for i, h in enumerate(header)]
    qual = ad.qual(a.get("schema"), a["table"])

    def kind(i):
        vals = [r[i] for r in data[:500] if i < len(r) and r[i] != ""]
        if vals and all(re.fullmatch(r"-?\d{1,18}", v) for v in vals):
            return ad.int_type
        if vals and all(re.fullmatch(r"-?\d*\.?\d+(e-?\d+)?", v, re.I) for v in vals):
            return ad.float_type
        return ad.text_type

    if a.get("create"):
        with ad.lock:
            ad.run("CREATE TABLE %s (%s)" % (qual, ", ".join("%s %s" % (ad.q(h), kind(i)) for i, h in enumerate(header))), 0)
            if not ad.autocommit:
                ad.commit()
    sql = "INSERT INTO %s (%s) VALUES (%s)" % (qual, ", ".join(ad.q(h) for h in header), ", ".join(ad.ph(i) for i in range(len(header))))
    clean = [[(None if v == "" else v) for v in (r + [""] * len(header))[: len(header)]] for r in data]
    for i in range(0, len(clean), 1000):
        ad.execute_many(sql, clean[i:i + 1000])
    return {"rows": len(clean), "columns": header}


def cmd_demo(a):
    path = a["path"]
    os.makedirs(os.path.dirname(path), exist_ok=True)
    if os.path.exists(path):
        os.remove(path)
    if a["family"] == "duckdb":
        import duckdb

        con = duckdb.connect(path)
        try:
            build_demo(con)
        finally:
            con.close()
    else:
        import sqlite3

        con = sqlite3.connect(path)
        try:
            build_demo(con)
            con.commit()
        finally:
            con.close()
    return {"path": path}


COMMANDS = {k[4:]: v for k, v in list(globals().items()) if k.startswith("cmd_")}


def handle(req):
    rid = req.get("id")
    try:
        fn = COMMANDS.get(req.get("cmd"))
        if fn is None:
            raise ValueError("Unknown command %s" % req.get("cmd"))
        send({"id": rid, "ok": True, "result": fn(req.get("args") or {})})
    except Exception as e:
        traceback.print_exc()
        send({"id": rid, "ok": False, "error": err_text(e)})


def main():
    pool = ThreadPoolExecutor(max_workers=16)
    send({"id": 0, "ok": True, "result": "ready"})
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            req = json.loads(line)
        except ValueError:
            continue
        pool.submit(handle, req)
    for ad in list(SESSIONS.values()):
        ad.close()


if __name__ == "__main__":
    main()
