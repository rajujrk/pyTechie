"""Table pages of DataFrames, Series, arrays, tensors and sequences for the data viewer.

Shared by the Python Console / notebook kernel (pytechie_kernel.py imports it) and the debugger,
which loads this file into the program being debugged with runpy.run_path. Standard library only;
pandas / numpy / torch / polars are used only when the value already is one of theirs.
"""


def kind(v):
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


def cell(x):
    s = str(x)
    return s if len(s) <= 500 else s[:500] + "…"


def table_of(v, offset=0, limit=200):
    """One page of `v` as {columns, dtypes, rows (index first), total, stats}."""
    k = kind(v)
    if k == "polars":
        v, k = v.to_pandas(), "dataframe"
    if k == "tensor":
        v, k = v.detach().cpu().numpy(), "ndarray"
    if k == "series":
        v, k = v.to_frame(), "dataframe"
    if k == "dataframe":
        sl = v.iloc[offset:offset + limit]
        cols = [str(c) for c in v.columns]
        rows = [[str(i)] + [cell(x) for x in row] for i, row in zip(sl.index, sl.itertuples(index=False, name=None))]
        stats = None
        try:
            desc = v.describe(include="all").fillna("")
            stats = {str(c): {str(s): cell(val) for s, val in desc[c].items()} for c in desc.columns}
        except Exception:
            pass
        return {"columns": cols, "dtypes": [str(t) for t in v.dtypes], "rows": rows, "total": int(len(v)), "stats": stats}
    if k in ("ndarray", "array"):
        arr = v if v.ndim == 2 else v.reshape(-1, 1) if v.ndim == 1 else v.reshape(v.shape[0], -1)
        sl = arr[offset:offset + limit]
        cols = [str(i) for i in range(arr.shape[1])]
        rows = [[str(offset + i)] + [cell(x) for x in row] for i, row in enumerate(sl.tolist())]
        return {"columns": cols, "dtypes": [str(arr.dtype)] * len(cols), "rows": rows, "total": int(arr.shape[0]), "stats": None}
    if isinstance(v, (list, tuple)):
        sl = v[offset:offset + limit]
        if sl and all(isinstance(r, (list, tuple)) for r in sl):  # a list of rows
            width = max(len(r) for r in sl)
            rows = [[str(offset + i)] + [cell(r[j]) if j < len(r) else "" for j in range(width)] for i, r in enumerate(sl)]
            return {"columns": [str(j) for j in range(width)], "dtypes": [""] * width, "rows": rows, "total": len(v), "stats": None}
        return {"columns": ["value"], "dtypes": [""], "rows": [[str(offset + i), cell(x)] for i, x in enumerate(sl)], "total": len(v), "stats": None}
    if isinstance(v, dict):
        items = list(v.items())[offset:offset + limit]
        return {"columns": ["value"], "dtypes": [""], "rows": [[str(key), cell(x)] for key, x in items], "total": len(v), "stats": None}
    raise TypeError(f"a {type(v).__name__} cannot be viewed as a table")
