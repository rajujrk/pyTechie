import type { RunConfig } from '../../../shared/types'
import { invoke, joinPath } from '../api'

export interface Template {
  id: string
  name: string
  desc: string
  icon: string
  packages: string[]
  files: Record<string, string>
  runConfigs?: Array<Omit<RunConfig, 'id' | 'env'> & { env?: Record<string, string> }>
  post?: string[][] // python args run inside the new environment
}

function notebook(cells: Array<['code' | 'markdown', string]>): string {
  return JSON.stringify(
    {
      cells: cells.map(([t, src]) => ({
        cell_type: t,
        metadata: {},
        source: src.split('\n').map((l, i, a) => (i < a.length - 1 ? l + '\n' : l)),
        ...(t === 'code' ? { outputs: [], execution_count: null } : {})
      })),
      metadata: { kernelspec: { display_name: 'Python 3', language: 'python', name: 'python3' }, language_info: { name: 'python' } },
      nbformat: 4,
      nbformat_minor: 5
    },
    null,
    1
  )
}

const GITIGNORE = `__pycache__/\n*.py[cod]\n.venv/\nvenv/\n.env\n.ipynb_checkpoints/\n.pytest_cache/\n.ruff_cache/\ndist/\nbuild/\n*.egg-info/\n.DS_Store\nmlruns/\nwandb/\nlightning_logs/\n`

const readme = (name: string, body: string): string => `# ${name}\n\n${body}\n\nCreated with PyTechie.\n`

export const TEMPLATES: Template[] = [
  {
    id: 'pure',
    name: 'Pure Python',
    desc: 'Package layout with pytest and Ruff config',
    icon: 'FileCode2',
    packages: ['pytest'],
    files: {
      'main.py': `"""Entry point."""\n\n\ndef greet(name: str) -> str:\n    return f"Hello, {name}!"\n\n\nif __name__ == "__main__":\n    print(greet("PyTechie"))\n`,
      'tests/test_main.py': `from main import greet\n\n\ndef test_greet():\n    assert greet("Ada") == "Hello, Ada!"\n`,
      'pyproject.toml': `[project]\nname = "app"\nversion = "0.1.0"\nrequires-python = ">=3.9"\n\n[tool.ruff]\nline-length = 100\n\n[tool.ruff.lint]\nselect = ["E", "F", "W", "I", "B", "UP"]\n\n[tool.pytest.ini_options]\ntestpaths = ["tests"]\npythonpath = ["."]\n`
    },
    runConfigs: [
      { name: 'main', type: 'script', target: 'main.py', args: '', cwd: '' },
      { name: 'All tests', type: 'pytest', target: 'tests', args: '', cwd: '' }
    ]
  },
  {
    id: 'datasci',
    name: 'Data Science',
    desc: 'pandas, NumPy, Matplotlib, Seaborn + notebook',
    icon: 'ChartScatter',
    packages: ['numpy', 'pandas', 'matplotlib', 'seaborn'],
    files: {
      'data/sales.csv': 'month,region,units,price\n2026-01,North,120,9.5\n2026-01,South,98,9.9\n2026-02,North,134,9.5\n2026-02,South,110,9.7\n2026-03,North,150,9.2\n2026-03,South,121,9.6\n2026-04,North,162,9.1\n2026-04,South,140,9.4\n',
      'analysis.ipynb': notebook([
        ['markdown', '# Sales analysis\nExplore the sample dataset. Run cells with **Shift+Enter**; open DataFrames from the *Variables* tool window.'],
        ['code', 'import pandas as pd\nimport matplotlib.pyplot as plt\n\ndf = pd.read_csv("data/sales.csv", parse_dates=["month"])\ndf["revenue"] = df.units * df.price\ndf.head()'],
        ['code', 'df.groupby("region")[["units", "revenue"]].sum()'],
        ['code', 'pivot = df.pivot_table(index="month", columns="region", values="revenue")\npivot.plot(marker="o", title="Revenue by region")\nplt.ylabel("revenue")\nplt.show()']
      ]),
      'explore.py': `import pandas as pd\nimport matplotlib.pyplot as plt\n\ndf = pd.read_csv("data/sales.csv")\ndf["revenue"] = df.units * df.price\nprint(df.describe())\n\ndf.groupby("region").revenue.sum().plot.bar(title="Total revenue")\nplt.tight_layout()\nplt.show()  # appears in PyTechie's Plots tool window\n`
    },
    runConfigs: [{ name: 'explore', type: 'script', target: 'explore.py', args: '', cwd: '' }]
  },
  {
    id: 'sklearn',
    name: 'Machine Learning',
    desc: 'scikit-learn training pipeline with evaluation',
    icon: 'BrainCircuit',
    packages: ['scikit-learn', 'pandas', 'matplotlib', 'joblib'],
    files: {
      'train.py': `"""Train and evaluate a classifier on the Iris dataset."""\nimport joblib\nimport matplotlib.pyplot as plt\nfrom sklearn.datasets import load_iris\nfrom sklearn.ensemble import RandomForestClassifier\nfrom sklearn.metrics import ConfusionMatrixDisplay, classification_report\nfrom sklearn.model_selection import cross_val_score, train_test_split\nfrom sklearn.pipeline import make_pipeline\nfrom sklearn.preprocessing import StandardScaler\n\n\ndef main() -> None:\n    X, y = load_iris(return_X_y=True, as_frame=True)\n    X_train, X_test, y_train, y_test = train_test_split(X, y, test_size=0.25, stratify=y, random_state=42)\n\n    model = make_pipeline(StandardScaler(), RandomForestClassifier(n_estimators=200, random_state=42))\n    scores = cross_val_score(model, X_train, y_train, cv=5)\n    print(f"CV accuracy: {scores.mean():.3f} ± {scores.std():.3f}")\n\n    model.fit(X_train, y_train)\n    print(classification_report(y_test, model.predict(X_test)))\n    joblib.dump(model, "model.joblib")\n\n    ConfusionMatrixDisplay.from_estimator(model, X_test, y_test)\n    plt.title("Confusion matrix")\n    plt.show()\n\n\nif __name__ == "__main__":\n    main()\n`,
      'predict.py': `import joblib\nimport pandas as pd\n\n# model.joblib is produced locally by train.py. joblib/pickle files can execute code:\n# never load ones from untrusted sources.\nmodel = joblib.load("model.joblib")\nsample = pd.DataFrame([[5.1, 3.5, 1.4, 0.2]], columns=["sepal length (cm)", "sepal width (cm)", "petal length (cm)", "petal width (cm)"])\nprint("prediction:", model.predict(sample)[0])\n`
    },
    runConfigs: [{ name: 'train', type: 'script', target: 'train.py', args: '', cwd: '' }]
  },
  {
    id: 'pytorch',
    name: 'Deep Learning (PyTorch)',
    desc: 'Training loop with Apple-silicon MPS acceleration',
    icon: 'Flame',
    packages: ['torch', 'matplotlib'],
    files: {
      'train.py': `"""Minimal PyTorch training loop on a synthetic regression task."""\nimport matplotlib.pyplot as plt\nimport torch\nfrom torch import nn\nfrom torch.utils.data import DataLoader, TensorDataset\n\n\ndef pick_device() -> torch.device:\n    if torch.backends.mps.is_available():\n        return torch.device("mps")  # Apple-silicon GPU\n    if torch.cuda.is_available():\n        return torch.device("cuda")\n    return torch.device("cpu")\n\n\ndef make_data(n: int = 4096) -> TensorDataset:\n    x = torch.rand(n, 8) * 4 - 2\n    y = (x[:, :1] ** 2 + torch.sin(3 * x[:, 1:2]) + 0.1 * torch.randn(n, 1))\n    return TensorDataset(x, y)\n\n\ndef main(epochs: int = 30) -> None:\n    device = pick_device()\n    print("device:", device)\n    loader = DataLoader(make_data(), batch_size=128, shuffle=True)\n    model = nn.Sequential(nn.Linear(8, 64), nn.ReLU(), nn.Linear(64, 64), nn.ReLU(), nn.Linear(64, 1)).to(device)\n    opt = torch.optim.AdamW(model.parameters(), lr=3e-3)\n    loss_fn = nn.MSELoss()\n    history = []\n    for epoch in range(epochs):\n        total = 0.0\n        for xb, yb in loader:\n            xb, yb = xb.to(device), yb.to(device)\n            opt.zero_grad()\n            loss = loss_fn(model(xb), yb)\n            loss.backward()\n            opt.step()\n            total += loss.item() * len(xb)\n        history.append(total / len(loader.dataset))\n        print(f"epoch {epoch + 1:3d}  loss {history[-1]:.4f}")\n    torch.save(model.state_dict(), "model.pt")\n    plt.plot(history)\n    plt.xlabel("epoch")\n    plt.ylabel("MSE")\n    plt.title("Training loss")\n    plt.show()\n\n\nif __name__ == "__main__":\n    main()\n`
    },
    runConfigs: [{ name: 'train', type: 'script', target: 'train.py', args: '', cwd: '' }]
  },
  {
    id: 'tensorflow',
    name: 'TensorFlow / Keras',
    desc: 'Keras model with TensorBoard logging',
    icon: 'Layers',
    packages: ['tensorflow', 'matplotlib'],
    files: {
      'train.py': `"""Keras classifier on synthetic data with TensorBoard logs (open the TensorBoard tool window)."""\nimport numpy as np\nimport tensorflow as tf\n\n\ndef main() -> None:\n    rng = np.random.default_rng(0)\n    x = rng.normal(size=(5000, 20)).astype("float32")\n    y = (x[:, :5].sum(axis=1) > 0).astype("int32")\n    model = tf.keras.Sequential([\n        tf.keras.layers.Input((20,)),\n        tf.keras.layers.Dense(64, activation="relu"),\n        tf.keras.layers.Dropout(0.2),\n        tf.keras.layers.Dense(1, activation="sigmoid"),\n    ])\n    model.compile(optimizer="adam", loss="binary_crossentropy", metrics=["accuracy"])\n    tb = tf.keras.callbacks.TensorBoard(log_dir="logs")\n    model.fit(x, y, epochs=10, validation_split=0.2, callbacks=[tb])\n    model.save("model.keras")\n\n\nif __name__ == "__main__":\n    main()\n`
    },
    runConfigs: [{ name: 'train', type: 'script', target: 'train.py', args: '', cwd: '' }]
  },
  {
    id: 'hf',
    name: 'Hugging Face',
    desc: 'Transformers pipelines for NLP inference',
    icon: 'Smile',
    packages: ['transformers', 'torch'],
    files: {
      'main.py': `"""Run Hugging Face pipelines locally. Models download on first use."""\nfrom transformers import pipeline\n\n\ndef main() -> None:\n    classify = pipeline("sentiment-analysis", model="distilbert/distilbert-base-uncased-finetuned-sst-2-english")\n    for text in ["PyTechie makes ML work feel effortless.", "This bug ruined my afternoon."]:\n        print(text, "->", classify(text)[0])\n\n\nif __name__ == "__main__":\n    main()\n`
    },
    runConfigs: [{ name: 'main', type: 'script', target: 'main.py', args: '', cwd: '' }]
  },
  {
    id: 'llm',
    name: 'LLM App (Claude)',
    desc: 'Anthropic SDK chat app with streaming',
    icon: 'Sparkles',
    packages: ['anthropic', 'python-dotenv'],
    files: {
      'main.py': `"""Minimal Claude chat loop. Put ANTHROPIC_API_KEY in a .env file (see .env.example)."""\nimport anthropic\nfrom dotenv import load_dotenv\n\nload_dotenv()\nclient = anthropic.Anthropic()\n\n\ndef main() -> None:\n    history: list[dict] = []\n    print("Chat with Claude — empty line to quit.")\n    while (prompt := input("you> ").strip()):\n        history.append({"role": "user", "content": prompt})\n        with client.beta.messages.stream(\n            model="claude-opus-5-5",\n            max_tokens=64000,\n            messages=history,\n            betas=["server-side-fallback-2026-07-01"],\n            fallbacks="default",\n        ) as stream:\n            print("claude> ", end="", flush=True)\n            for text in stream.text_stream:\n                print(text, end="", flush=True)\n            message = stream.get_final_message()\n        print()\n        if message.stop_reason == "refusal":\n            print("(the model declined this request)")\n            history.pop()\n            continue\n        history.append({"role": "assistant", "content": message.content})\n\n\nif __name__ == "__main__":\n    main()\n`,
      '.env.example': 'ANTHROPIC_API_KEY=your-key-here\n'
    },
    runConfigs: [{ name: 'chat', type: 'script', target: 'main.py', args: '', cwd: '' }]
  },
  {
    id: 'fastapi',
    name: 'FastAPI',
    desc: 'Async REST API with tests and auto-reload',
    icon: 'Zap',
    packages: ['fastapi', 'uvicorn[standard]', 'httpx', 'pytest'],
    files: {
      'main.py': `from fastapi import FastAPI\nfrom pydantic import BaseModel\n\napp = FastAPI(title="PyTechie API")\n\n\nclass Item(BaseModel):\n    name: str\n    price: float\n\n\n@app.get("/")\ndef root() -> dict:\n    return {"message": "Hello from FastAPI"}\n\n\n@app.post("/items")\ndef create_item(item: Item) -> Item:\n    return item\n`,
      'test_main.py': `from fastapi.testclient import TestClient\n\nfrom main import app\n\nclient = TestClient(app)\n\n\ndef test_root():\n    assert client.get("/").json() == {"message": "Hello from FastAPI"}\n`
    },
    runConfigs: [
      { name: 'uvicorn', type: 'module', target: 'uvicorn', args: 'main:app --reload', cwd: '' },
      { name: 'tests', type: 'pytest', target: '', args: '', cwd: '' }
    ]
  },
  {
    id: 'flask',
    name: 'Flask',
    desc: 'Lightweight web app',
    icon: 'FlaskConical',
    packages: ['flask'],
    files: {
      'app.py': `from flask import Flask, jsonify\n\napp = Flask(__name__)\n\n\n@app.get("/")\ndef index():\n    return jsonify(message="Hello from Flask")\n\n\nif __name__ == "__main__":\n    app.run(debug=True, port=5000)\n`
    },
    runConfigs: [{ name: 'app', type: 'script', target: 'app.py', args: '', cwd: '' }]
  },
  {
    id: 'django',
    name: 'Django',
    desc: 'Full-stack framework project',
    icon: 'Globe',
    packages: ['django'],
    files: {},
    post: [['-m', 'django', 'startproject', 'config', '.']],
    runConfigs: [{ name: 'runserver', type: 'script', target: 'manage.py', args: 'runserver', cwd: '' }]
  },
  {
    id: 'streamlit',
    name: 'Streamlit',
    desc: 'Interactive data app',
    icon: 'LayoutDashboard',
    packages: ['streamlit', 'pandas', 'numpy'],
    files: {
      'app.py': `import numpy as np\nimport pandas as pd\nimport streamlit as st\n\nst.title("PyTechie Streamlit app")\nn = st.slider("Points", 10, 500, 100)\ndf = pd.DataFrame(np.random.randn(n, 2), columns=["x", "y"])\nst.line_chart(df)\n`
    },
    runConfigs: [{ name: 'streamlit', type: 'module', target: 'streamlit', args: 'run app.py', cwd: '' }]
  }
]

export interface CreateOpts {
  location: string
  template: Template
  env: 'venv' | 'uv' | 'conda' | 'existing' | 'none'
  base: string
  install: boolean
  git: boolean
}

export async function createProject(o: CreateOpts, log: (s: string) => void): Promise<{ interpreter?: string }> {
  const name = o.location.split('/').pop() ?? 'project'
  if (await invoke<boolean>('fs:exists', o.location)) {
    const files = await invoke<unknown[]>('fs:readDir', o.location)
    if (files.length) throw new Error(`${o.location} already exists and is not empty`)
  } else await invoke('fs:create', o.location, true)
  log(`Creating ${o.template.name} project in ${o.location}\n`)
  const files: Record<string, string> = { '.gitignore': GITIGNORE, 'README.md': readme(name, o.template.desc), ...o.template.files }
  if (o.template.packages.length) files['requirements.txt'] = o.template.packages.join('\n') + '\n'
  for (const [rel, content] of Object.entries(files)) await invoke('fs:writeFile', joinPath(o.location, rel), content)
  let interpreter: string | undefined
  if (o.env === 'existing') interpreter = o.base
  else if (o.env !== 'none') interpreter = await invoke<string>('python:createEnv', { tool: o.env, base: o.base, location: joinPath(o.location, '.venv') })
  if (interpreter && o.install && o.template.packages.length) {
    log(`Installing ${o.template.packages.join(', ')} — this can take a while for large ML frameworks…\n`)
    const ok = await invoke<boolean>('python:pip', interpreter, 'install', o.template.packages)
    if (!ok) log('⚠ Package installation failed; you can retry from Python Packages.\n')
  }
  if (interpreter) for (const args of o.template.post ?? []) {
    log(`$ python ${args.join(' ')}\n`)
    const r = await invoke<{ code: number; stdout: string; stderr: string }>('plugins:exec', interpreter, args, { cwd: o.location, python: interpreter })
    log(r.stdout + r.stderr)
  }
  if (o.git) {
    await invoke('git:init', o.location).catch((e) => log(`git init failed: ${e}\n`))
    log('Initialized Git repository\n')
  }
  const runConfigs: RunConfig[] = (o.template.runConfigs ?? []).map((c, i) => ({ ...c, env: c.env ?? {}, id: `tpl-${i}-${c.name}` }))
  await invoke('project:save', o.location, { interpreter, runConfigs, activeRunConfig: runConfigs[0]?.id, breakpoints: {}, bookmarks: [] })
  log('✔ Project created\n')
  return { interpreter }
}
