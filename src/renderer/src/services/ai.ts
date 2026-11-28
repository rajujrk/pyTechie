import { create } from 'zustand'
import { basename, invoke, on, relPath, uid } from '../api'
import { errorText, getState, notify, showTool } from '../store'
import { currentFile, getActiveEditor, modelFor, selectedText } from './editor'

export interface ChatMsg {
  id: string
  role: 'user' | 'assistant'
  content: string
  prompt?: string // the user's own text, without attached file/selection context
  display?: string
  streaming?: boolean
  error?: string
}

interface ChatState {
  messages: ChatMsg[]
  busyId: string | null
  draft: string
  includeFile: boolean
  includeSelection: boolean
  set: (p: Partial<ChatState>) => void
}

const load = (): ChatMsg[] => {
  try {
    return (JSON.parse(localStorage.getItem('pytechie.chat') || '[]') as ChatMsg[]).map((m) => ({ ...m, streaming: false }))
  } catch {
    return []
  }
}

export const useChat = create<ChatState>((set) => ({
  messages: load(),
  busyId: null,
  draft: '',
  includeFile: true,
  includeSelection: true,
  set: (p) => set(p)
}))

const persist = (): void => {
  // store only typed prompts: attached file contents would quickly fill the storage quota
  const msgs = useChat.getState().messages.slice(-60).map((m) => (m.role === 'user' ? { ...m, content: m.prompt ?? m.content } : m))
  try {
    localStorage.setItem('pytechie.chat', JSON.stringify(msgs))
  } catch {
    /* quota exceeded: the history stays in memory for this session */
  }
}

on<{ id: string; text: string }>('ai:delta', ({ id, text }) => {
  useChat.setState((s) => ({ messages: s.messages.map((m) => (m.id === id ? { ...m, content: m.content + text } : m)) }))
})
on<{ id: string; error?: string; aborted?: boolean }>('ai:done', ({ id, error, aborted }) => {
  useChat.setState((s) => ({
    busyId: s.busyId === id ? null : s.busyId,
    messages: s.messages.map((m) => (m.id === id ? { ...m, streaming: false, error, content: m.content || (aborted ? '_Stopped._' : '') } : m))
  }))
  persist()
})

const MAX_CONTEXT_CHARS = 400_000

function systemPrompt(): string {
  const s = getState()
  return [
    'You are PyTechie AI, an expert Python, data-science and machine-learning engineering assistant built into the PyTechie IDE.',
    'Give precise, practical answers. When you write code, use fenced code blocks with a language tag and produce complete, runnable snippets that fit the user’s project.',
    'Prefer the libraries already used in the project. Explain non-obvious decisions briefly.',
    s.project ? `Project: ${s.project.name}.` : '',
    s.interpreter ? `Python interpreter: ${s.interpreter.label} (${s.interpreter.kind}).` : 'No Python interpreter is configured yet.'
  ]
    .filter(Boolean)
    .join('\n')
}

function contextBlock(includeFile: boolean, includeSelection: boolean): string {
  const s = getState()
  const path = currentFile()
  const parts: string[] = []
  const sel = includeSelection ? selectedText() : ''
  if (path && includeFile) {
    const text = modelFor(path)?.getValue() ?? ''
    const rel = s.project ? relPath(s.project.root, path) : path
    if (text.length > MAX_CONTEXT_CHARS) notify('warning', 'File too large to attach', `${basename(path)} is ${Math.round(text.length / 1000)}k characters; only the selection is sent.`)
    else if (text) parts.push(`Current file \`${rel}\`:\n\`\`\`python\n${text}\n\`\`\``)
  }
  if (sel) {
    const ln = getActiveEditor()?.getSelection()
    parts.push(`Selected code${ln ? ` (lines ${ln.startLineNumber}-${ln.endLineNumber})` : ''}:\n\`\`\`python\n${sel}\n\`\`\``)
  }
  return parts.join('\n\n')
}

export async function ask(prompt: string, opts: { includeFile?: boolean; includeSelection?: boolean; display?: string; extraContext?: string } = {}): Promise<void> {
  const st = useChat.getState()
  if (st.busyId) return
  showTool('ai')
  const ctx = [opts.extraContext, contextBlock(opts.includeFile ?? st.includeFile, opts.includeSelection ?? st.includeSelection)].filter(Boolean).join('\n\n')
  const userMsg: ChatMsg = { id: uid(), role: 'user', content: ctx ? `${ctx}\n\n${prompt}` : prompt, prompt, display: opts.display ?? prompt }
  const reply: ChatMsg = { id: uid(), role: 'assistant', content: '', streaming: true }
  // only the newest message carries the attached code; earlier turns resend just their prompt,
  // otherwise every question would resend another full copy of the file
  const earlier = st.messages.filter((m) => !m.error && m.content).map((m) => ({ role: m.role, content: m.role === 'user' ? (m.prompt ?? m.content) : m.content }))
  const history = [...earlier, { role: userMsg.role, content: userMsg.content }].slice(-30)
  useChat.setState({ messages: [...st.messages, userMsg, reply], busyId: reply.id, draft: '' })
  try {
    await invoke('ai:chat', reply.id, systemPrompt(), history)
  } catch (e) {
    useChat.setState((s) => ({ busyId: null, messages: s.messages.map((m) => (m.id === reply.id ? { ...m, streaming: false, error: errorText(e) } : m)) }))
  }
}

export function abort(): void {
  const id = useChat.getState().busyId
  if (id) void invoke('ai:abort', id)
}

export function clearChat(): void {
  abort()
  useChat.setState({ messages: [], busyId: null })
  persist()
}

function requireCode(): boolean {
  if (selectedText() || currentFile()) return true
  notify('info', 'Open a file or select code first')
  return false
}

export const explain = (): void => {
  if (requireCode()) void ask(selectedText() ? 'Explain what the selected code does, step by step, and point out anything surprising.' : 'Explain what this file does and how its parts fit together.', { display: 'Explain code' })
}
export const docstring = (): void => {
  if (requireCode()) void ask('Write Google-style docstrings (with Args/Returns/Raises and types) for the selected code, or for every public function and class in the file if nothing is selected. Return the updated code only.', { display: 'Generate docstrings' })
}
export const generateTests = (): void => {
  if (requireCode()) void ask('Write thorough pytest unit tests for the selected code (or the file). Cover edge cases and failure modes, use fixtures/parametrize where helpful, and name the test file I should create.', { display: 'Generate tests' })
}
export const refactor = (): void => {
  if (requireCode()) void ask('Suggest a refactoring that improves readability, performance and type safety of the selected code (or the file). Show the refactored code and summarize the changes.', { display: 'Suggest refactoring' })
}
export const findProblems = (): void => {
  if (requireCode()) void ask('Review this code like a senior Python engineer: find bugs, edge cases, performance and security problems. List each issue with the line and a concrete fix.', { display: 'Find problems' })
}
export const fixProblem = (path: string, line: number, message: string): void => {
  const m = modelFor(path)
  const snippet = m ? m.getLinesContent().slice(Math.max(0, line - 15), line + 15).join('\n') : ''
  void ask(`Line ${line} of \`${basename(path)}\` has this problem: "${message}". Explain the cause and give the corrected code.`, {
    includeFile: false,
    includeSelection: false,
    display: `Fix: ${message}`,
    extraContext: snippet ? `Code around line ${line}:\n\`\`\`python\n${snippet}\n\`\`\`` : ''
  })
}

export function explainRunError(runId: string): void {
  const run = getState().runs.find((r) => r.id === runId)
  if (!run) return
  const out = run.output.map((o) => o.text).join('')
  const tail = out.slice(-12000)
  void ask(`My program "${run.name}" failed. Explain the error and how to fix it.`, {
    display: `Explain error in ${run.name}`,
    includeSelection: false,
    extraContext: `Program output (last part):\n\`\`\`text\n${tail}\n\`\`\``
  })
}

export async function commitMessage(): Promise<string> {
  const root = getState().project?.root
  if (!root) return ''
  const staged = await invoke<string>('git:diffText', root, ['--cached']).catch(() => '')
  const diff = staged || (await invoke<string>('git:diffText', root, ['HEAD']).catch(() => ''))
  if (!diff.trim()) throw new Error('No changes to describe')
  return (
    await invoke<string>(
      'ai:complete',
      'You write git commit messages. Reply with only the message: a concise imperative subject line (max 72 chars), a blank line, then a short bullet list of the key changes.',
      `Write a commit message for this diff:\n\n${diff.slice(0, 200_000)}`,
      2048
    )
  ).trim()
}
