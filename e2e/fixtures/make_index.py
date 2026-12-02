"""Builds a tiny PEP 503 package index (two versions of pytechie-e2e-demo) for the Python Packages e2e step."""
import base64
import hashlib
import os
import sys
import zipfile

root = sys.argv[1]
files = os.path.join(root, "files")
os.makedirs(files, exist_ok=True)
links = []
for ver in ("1.0.0", "1.1.0"):
    name = f"pytechie_e2e_demo-{ver}-py3-none-any.whl"
    info = f"pytechie_e2e_demo-{ver}.dist-info"
    entries = {
        "pytechie_e2e_demo/__init__.py": f'VERSION = "{ver}"\n',
        f"{info}/METADATA": f"Metadata-Version: 2.1\nName: pytechie-e2e-demo\nVersion: {ver}\nSummary: PyTechie e2e demo package\n",
        f"{info}/WHEEL": "Wheel-Version: 1.0\nGenerator: pytechie-e2e\nRoot-Is-Purelib: true\nTag: py3-none-any\n",
    }
    record = []
    for path, text in entries.items():
        digest = base64.urlsafe_b64encode(hashlib.sha256(text.encode()).digest()).rstrip(b"=").decode()
        record.append(f"{path},sha256={digest},{len(text.encode())}")
    record.append(f"{info}/RECORD,,")
    entries[f"{info}/RECORD"] = "\n".join(record) + "\n"
    with zipfile.ZipFile(os.path.join(files, name), "w") as z:
        for path, text in entries.items():
            z.writestr(path, text)
    links.append(f'<a href="../../files/{name}">{name}</a>')
project = os.path.join(root, "simple", "pytechie-e2e-demo")
os.makedirs(project, exist_ok=True)
with open(os.path.join(project, "index.html"), "w") as f:
    f.write("<!DOCTYPE html><html><body>" + "<br>".join(links) + "</body></html>")
with open(os.path.join(root, "simple", "index.html"), "w") as f:
    f.write('<!DOCTYPE html><html><body><a href="pytechie-e2e-demo/">pytechie-e2e-demo</a></body></html>')
