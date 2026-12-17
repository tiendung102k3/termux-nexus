#!/usr/bin/env python3
"""Read-only SQLite inspector using Python stdlib sqlite3."""
import json
import sqlite3
import sys
import urllib.parse

MAX_ROWS = 200


def connect_ro(db_path):
    uri = f"file:{urllib.parse.quote(db_path)}?mode=ro"
    conn = sqlite3.connect(uri, uri=True, timeout=2.0)
    conn.row_factory = sqlite3.Row
    return conn


def serialize_val(v):
    if isinstance(v, (bytes, bytearray)):
        return f"<BLOB {len(v)} bytes>"
    return v


def inspect_db(db_path):
    conn = connect_ro(db_path)
    try:
        cur = conn.cursor()
        cur.execute(
            "SELECT name, type, sql FROM sqlite_master "
            "WHERE type IN ('table', 'view') AND name NOT LIKE 'sqlite_%' "
            "ORDER BY type, name"
        )
        items = []
        for row in cur.fetchall():
            name = row["name"]
            count = None
            try:
                safe_ident = '"' + name.replace('"', '""') + '"'
                count = cur.execute(f"SELECT COUNT(*) FROM {safe_ident}").fetchone()[0]
            except Exception:
                pass
            items.append({
                "name": name,
                "type": row["type"],
                "sql": row["sql"] or "",
                "rows": count,
            })
        return {"ok": True, "tables": items}
    finally:
        conn.close()


def run_query(db_path, sql):
    q = (sql or "").strip().rstrip(";")
    if not q:
        raise ValueError("SQL query is empty")
    if ";" in q:
        raise ValueError("Only a single read-only statement is allowed")
    first = q.split(None, 1)[0].upper()
    if first not in ("SELECT", "PRAGMA", "EXPLAIN", "WITH"):
        raise ValueError("Only read-only SELECT / WITH / PRAGMA / EXPLAIN queries are permitted")

    conn = connect_ro(db_path)
    try:
        cur = conn.cursor()
        cur.execute(q)
        cols = [d[0] for d in (cur.description or [])]
        rows = []
        for row in cur.fetchmany(MAX_ROWS):
            rows.append([serialize_val(row[i]) for i in range(len(cols))])
        truncated = cur.fetchone() is not None
        return {
            "ok": True,
            "columns": cols,
            "rows": rows,
            "rowCount": len(rows),
            "truncated": truncated,
        }
    finally:
        conn.close()


def main():
    mode = sys.argv[1]
    db_path = sys.argv[2]
    if mode == "inspect":
        out = inspect_db(db_path)
    elif mode == "query":
        sql = sys.argv[3] if len(sys.argv) > 3 else ""
        out = run_query(db_path, sql)
    else:
        raise ValueError("Unsupported mode")
    print(json.dumps(out))


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        print(json.dumps({"ok": False, "error": str(exc)}), file=sys.stderr)
        sys.exit(1)
