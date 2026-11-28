// ML Snippets — commands (Find Action ⇧⌘A) and a gallery tool window that insert code at the caret.
const { h } = pytechie.lib

const SNIPPETS = [
  {
    id: 'seed', title: 'Seed everything (reproducibility)', tags: 'python numpy torch',
    code: `import os\nimport random\n\nimport numpy as np\n\n\ndef seed_everything(seed: int = 42) -> None:\n    random.seed(seed)\n    np.random.seed(seed)\n    os.environ["PYTHONHASHSEED"] = str(seed)\n    try:\n        import torch\n        torch.manual_seed(seed)\n        torch.cuda.manual_seed_all(seed)\n    except ImportError:\n        pass\n`
  },
  {
    id: 'torch-loop', title: 'PyTorch training loop with validation', tags: 'torch',
    code: `import torch\nfrom torch import nn\n\n\ndef train(model: nn.Module, train_loader, val_loader, epochs: int = 10, lr: float = 1e-3):\n    device = torch.device("mps" if torch.backends.mps.is_available() else "cuda" if torch.cuda.is_available() else "cpu")\n    model.to(device)\n    opt = torch.optim.AdamW(model.parameters(), lr=lr)\n    loss_fn = nn.CrossEntropyLoss()\n    for epoch in range(epochs):\n        model.train()\n        for x, y in train_loader:\n            x, y = x.to(device), y.to(device)\n            opt.zero_grad()\n            loss = loss_fn(model(x), y)\n            loss.backward()\n            opt.step()\n        model.eval()\n        correct = total = 0\n        with torch.no_grad():\n            for x, y in val_loader:\n                x, y = x.to(device), y.to(device)\n                correct += (model(x).argmax(1) == y).sum().item()\n                total += len(y)\n        print(f"epoch {epoch + 1}: loss={loss.item():.4f} val_acc={correct / total:.3f}")\n    return model\n`
  },
  {
    id: 'torch-dataset', title: 'PyTorch Dataset from a CSV file', tags: 'torch pandas',
    code: `import pandas as pd\nimport torch\nfrom torch.utils.data import Dataset\n\n\nclass CsvDataset(Dataset):\n    def __init__(self, path: str, target: str):\n        df = pd.read_csv(path)\n        self.y = torch.tensor(df.pop(target).values)\n        self.x = torch.tensor(df.values, dtype=torch.float32)\n\n    def __len__(self) -> int:\n        return len(self.y)\n\n    def __getitem__(self, i):\n        return self.x[i], self.y[i]\n`
  },
  {
    id: 'sk-pipeline', title: 'scikit-learn pipeline + grid search', tags: 'sklearn',
    code: `from sklearn.compose import ColumnTransformer\nfrom sklearn.ensemble import GradientBoostingClassifier\nfrom sklearn.impute import SimpleImputer\nfrom sklearn.model_selection import GridSearchCV\nfrom sklearn.pipeline import Pipeline\nfrom sklearn.preprocessing import OneHotEncoder, StandardScaler\n\n\ndef build_search(numeric: list[str], categorical: list[str]) -> GridSearchCV:\n    pre = ColumnTransformer([\n        ("num", Pipeline([("impute", SimpleImputer(strategy="median")), ("scale", StandardScaler())]), numeric),\n        ("cat", Pipeline([("impute", SimpleImputer(strategy="most_frequent")), ("onehot", OneHotEncoder(handle_unknown="ignore"))]), categorical),\n    ])\n    pipe = Pipeline([("pre", pre), ("model", GradientBoostingClassifier())])\n    grid = {"model__n_estimators": [100, 300], "model__learning_rate": [0.05, 0.1], "model__max_depth": [2, 3]}\n    return GridSearchCV(pipe, grid, cv=5, n_jobs=-1, scoring="f1_macro")\n`
  },
  {
    id: 'eda', title: 'pandas quick EDA report', tags: 'pandas matplotlib',
    code: `import matplotlib.pyplot as plt\nimport pandas as pd\n\n\ndef quick_eda(df: pd.DataFrame) -> None:\n    print(df.shape)\n    print(df.dtypes.value_counts())\n    missing = df.isna().mean().sort_values(ascending=False)\n    print("missing ratio:\\n", missing[missing > 0])\n    display(df.describe(include="all").T)  # noqa: F821 (available in the console / notebooks)\n    num = df.select_dtypes("number")\n    if not num.empty:\n        num.hist(bins=30, figsize=(12, 8))\n        plt.tight_layout()\n        plt.show()\n        plt.matshow(num.corr(), cmap="coolwarm")\n        plt.colorbar()\n        plt.show()\n`
  },
  {
    id: 'hf-finetune', title: 'Hugging Face Trainer fine-tuning', tags: 'transformers datasets',
    code: `from datasets import load_dataset\nfrom transformers import AutoModelForSequenceClassification, AutoTokenizer, Trainer, TrainingArguments\n\nmodel_id = "distilbert/distilbert-base-uncased"\nds = load_dataset("imdb")\ntok = AutoTokenizer.from_pretrained(model_id)\nds = ds.map(lambda b: tok(b["text"], truncation=True, padding="max_length", max_length=256), batched=True)\nmodel = AutoModelForSequenceClassification.from_pretrained(model_id, num_labels=2)\nargs = TrainingArguments("out", per_device_train_batch_size=16, num_train_epochs=1, eval_strategy="epoch", logging_dir="logs", report_to="tensorboard")\ntrainer = Trainer(model=model, args=args, train_dataset=ds["train"].shuffle(seed=0).select(range(2000)), eval_dataset=ds["test"].select(range(500)))\ntrainer.train()\n`
  },
  {
    id: 'claude', title: 'Claude API call (Anthropic SDK)', tags: 'llm anthropic',
    code: `import anthropic\n\nclient = anthropic.Anthropic()  # reads ANTHROPIC_API_KEY\n\nresponse = client.beta.messages.create(\n    model="claude-opus-5-5",\n    max_tokens=16000,\n    betas=["server-side-fallback-2026-07-01"],\n    fallbacks="default",\n    messages=[{"role": "user", "content": "Summarize the key ideas of gradient boosting."}],\n)\nif response.stop_reason == "refusal":\n    print("The model declined this request.")\nelse:\n    print("".join(block.text for block in response.content if block.type == "text"))\n`
  },
  {
    id: 'early-stop', title: 'Early stopping helper', tags: 'training',
    code: `class EarlyStopping:\n    def __init__(self, patience: int = 5, min_delta: float = 0.0):\n        self.patience, self.min_delta = patience, min_delta\n        self.best = float("inf")\n        self.bad_epochs = 0\n\n    def step(self, val_loss: float) -> bool:\n        """Returns True when training should stop."""\n        if val_loss < self.best - self.min_delta:\n            self.best, self.bad_epochs = val_loss, 0\n        else:\n            self.bad_epochs += 1\n        return self.bad_epochs >= self.patience\n`
  },
  {
    id: 'subplots', title: 'Matplotlib metrics dashboard', tags: 'matplotlib',
    code: `import matplotlib.pyplot as plt\n\n\ndef plot_history(history: dict[str, list[float]]) -> None:\n    fig, axes = plt.subplots(1, len(history), figsize=(5 * len(history), 4))\n    for ax, (name, values) in zip(axes if len(history) > 1 else [axes], history.items()):\n        ax.plot(values, marker="o")\n        ax.set_title(name)\n        ax.set_xlabel("epoch")\n        ax.grid(alpha=0.3)\n    fig.tight_layout()\n    plt.show()\n`
  }
]

for (const s of SNIPPETS) pytechie.registerCommand(`insert.${s.id}`, `ML Snippet: ${s.title}`, () => pytechie.workspace.insertText(s.code))

pytechie.registerToolWindow({
  id: 'gallery',
  title: 'ML Snippets',
  icon: 'Shapes',
  side: 'right',
  render(el) {
    const list = h('div', { className: 'panel-body' })
    const filter = h('input', { className: 'input grow', placeholder: 'Filter snippets', style: { height: '24px' } })
    const draw = () => {
      const q = filter.value.toLowerCase()
      list.replaceChildren(...SNIPPETS.filter((s) => !q || `${s.title} ${s.tags}`.toLowerCase().includes(q)).map((s) =>
        h('div', { style: { padding: '8px 12px', borderBottom: '1px solid var(--border)' } },
          h('div', { className: 'row' }, h('b', { className: 'grow' }, s.title), h('button', { className: 'btn small primary', onClick: () => pytechie.workspace.insertText(s.code) }, 'Insert')),
          h('div', { className: 'faint', style: { fontSize: '11.5px', margin: '2px 0 6px' } }, s.tags),
          h('pre', { className: 'mono', style: { margin: '0', fontSize: '11.5px', maxHeight: '90px', overflow: 'hidden', color: 'var(--text-dim)' } }, s.code.split('\n').slice(0, 6).join('\n')))))
    }
    filter.addEventListener('input', draw)
    el.append(h('div', { className: 'col', style: { gap: '0', height: '100%' } }, h('div', { className: 'panel-head' }, h('span', { className: 'title' }, 'ML Snippets'), filter), list))
    draw()
  }
})
