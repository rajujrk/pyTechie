import { Bot, Copy, FileCode2, FilePlus, KeyRound, Plus, Send, Settings, Square, User, Wand2, TextCursorInput, Replace, CircleAlert } from 'lucide-react'
import DOMPurify from 'dompurify'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { invoke, joinPath } from '../../api'
import { monaco } from '../../monaco/setup'
import * as ai from '../../services/ai'
import { currentFile, getActiveEditor, openFile } from '../../services/editor'
import { notify, openDialog, useStore } from '../../store'
import { Markdown, PanelHead } from '../common'

function CodeBlock({ code, lang, streaming }: { code: string; lang: string; streaming?: boolean }): JSX.Element {
  const ref = useRef<HTMLElement>(null)
  useEffect(() => {
    if (streaming || !ref.current) return
    const language = lang === 'py' ? 'python' : lang || 'python'
    // colorize escapes token text; AI output is untrusted, so sanitize the markup as well
    void monaco.editor.colorize(code, language, { tabSize: 4 }).then((html) => {
      if (ref.current) ref.current.innerHTML = DOMPurify.sanitize(html)
    })
  }, [code, lang, streaming])
  const insert = (replaceSel: boolean): void => {
    const ed = getActiveEditor()
    const sel = ed?.getSelection()
    if (!ed || !sel) {
      notify('info', 'Open a file and place the caret first')
      return
    }
    ed.executeEdits('ai', [{ range: replaceSel ? sel : new monaco.Range(sel.positionLineNumber, sel.positionColumn, sel.positionLineNumber, sel.positionColumn), text: code, forceMoveMarkers: true }])
    ed.focus()
  }
  const newFile = async (): Promise<void> => {
    const root = (await import('../../store')).getState().project?.root
    if (!root) return
    const ext = lang === 'python' || lang === 'py' || !lang ? 'py' : lang === 'bash' || lang === 'sh' ? 'sh' : lang
    let p = joinPath(root, `ai_snippet.${ext}`)
    for (let i = 2; await invoke<boolean>('fs:exists', p); i++) p = joinPath(root, `ai_snippet_${i}.${ext}`)
    await invoke('fs:writeFile', p, code.endsWith('\n') ? code : code + '\n')
    await openFile(p)
  }
  return (
    <div style={{ margin: '8px 0' }}>
      <pre style={{ margin: 0, background: 'var(--editor-bg)', border: '1px solid var(--border)', borderRadius: 8, padding: '10px 12px', overflow: 'auto', font: '12.5px/1.55 var(--mono)' }}>
        <code ref={ref}>{code}</code>
      </pre>
      {!streaming && (
        <div className="code-actions" style={{ marginTop: 4 }}>
          <span className="faint" style={{ fontSize: 11, marginRight: 'auto' }}>{lang || 'code'}</span>
          <button className="btn small" title="Copy" onClick={() => void navigator.clipboard.writeText(code).then(() => notify('success', 'Copied to clipboard'))}><Copy size={11} /></button>
          <button className="btn small" title="Insert at caret" onClick={() => insert(false)}><TextCursorInput size={11} /> Insert</button>
          <button className="btn small" title="Replace selection" onClick={() => insert(true)}><Replace size={11} /> Replace</button>
          <button className="btn small" title="Create new file" onClick={() => void newFile()}><FilePlus size={11} /></button>
        </div>
      )}
    </div>
  )
}

function MessageBody({ text, streaming }: { text: string; streaming?: boolean }): JSX.Element {
  const parts: JSX.Element[] = []
  const re = /```([\w+-]*)\n([\s\S]*?)(```|$)/g
  let last = 0
  let m: RegExpExecArray | null
  let i = 0
  while ((m = re.exec(text))) {
    if (m.index > last) parts.push(<Markdown key={i++} text={text.slice(last, m.index)} />)
    parts.push(<CodeBlock key={i++} code={m[2].replace(/\n$/, '')} lang={m[1]} streaming={streaming && m[3] === ''} />)
    last = m.index + m[0].length
    if (m[3] === '') break
  }
  if (last < text.length) parts.push(<Markdown key={i++} text={text.slice(last)} />)
  return <>{parts}</>
}

function KeySetup(): JSX.Element {
  const settings = useStore((s) => s.settings)!
  const [key, setKey] = useState('')
  const [saved, setSaved] = useState<boolean | null>(null)
  useEffect(() => {
    void invoke<{ hasAnthropicKey: boolean }>('app:info').then((i) => setSaved(i.hasAnthropicKey))
  }, [])
  if (settings.ai.provider !== 'anthropic' || saved !== false) return <></>
  return (
    <div className="card" style={{ margin: 12 }}>
      <div className="row" style={{ fontWeight: 600, marginBottom: 6 }}><KeyRound size={15} className="info" /> Connect Claude</div>
      <div className="dim" style={{ fontSize: 12.5, marginBottom: 8 }}>
        Paste an Anthropic API key to enable chat, code actions and inline completion. It is stored encrypted in your macOS Keychain.
      </div>
      <div className="row">
        <input className="input grow" type="password" placeholder="sk-ant-…" value={key} onChange={(e) => setKey(e.target.value)} />
        <button className="btn primary" disabled={!key.trim()} onClick={async () => {
          await invoke('secret:set', 'anthropic', key.trim())
          setSaved(true)
          notify('success', 'Anthropic API key saved')
        }}>Save</button>
      </div>
      <div className="faint" style={{ fontSize: 12, marginTop: 8 }}>
        Prefer a local model? <a onClick={() => openDialog('settings', { page: 'ai' })}>Use Ollama or LM Studio</a>.
      </div>
    </div>
  )
}

export function AiView(): JSX.Element {
  const chat = ai.useChat()
  const settings = useStore((s) => s.settings)!
  const hasFile = useStore((s) => !!s.tabs.find((t) => t.id === s.activeTab && t.kind === 'code'))
  const logRef = useRef<HTMLDivElement>(null)
  const stick = useRef(true)
  useLayoutEffect(() => {
    if (stick.current) logRef.current?.scrollTo(0, logRef.current.scrollHeight)
  }, [chat.messages])
  const send = (): void => {
    const text = chat.draft.trim()
    if (!text) return
    stick.current = true
    void ai.ask(text)
  }
  const providerLabel = { anthropic: 'Claude', openai: 'OpenAI', ollama: 'Ollama', lmstudio: 'LM Studio' }[settings.ai.provider]
  return (
    <div className="chat">
      <PanelHead>
        <span className="badge accent" title="Model">{providerLabel} · {settings.ai.model}</span>
        <button className="icon-btn sm" title="New chat" onClick={ai.clearChat}><Plus size={14} /></button>
        <button className="icon-btn sm" title="AI settings" onClick={() => openDialog('settings', { page: 'ai' })}><Settings size={13} /></button>
      </PanelHead>
      <KeySetup />
      <div className="chat-log" ref={logRef} onScroll={(e) => { const el = e.currentTarget; stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40 }}>
        {chat.messages.length === 0 && (
          <div className="empty" style={{ paddingTop: 30 }}>
            <div className="logo-mark" style={{ width: 52, height: 52, fontSize: 20, borderRadius: 14 }}><Bot size={26} /></div>
            <div style={{ fontWeight: 600, color: 'var(--text)' }}>PyTechie AI Assistant</div>
            <div style={{ maxWidth: 300 }}>Ask about your code, debug errors, design ML pipelines, or generate tests. The current file and selection are attached automatically.</div>
            <div className="col" style={{ width: '100%', maxWidth: 320, marginTop: 6 }}>
              {['How do I speed up this pandas code?', 'Write a PyTorch Dataset for CSV files', 'Explain the bias-variance trade-off with an example'].map((p) => (
                <button key={p} className="btn" style={{ justifyContent: 'flex-start' }} onClick={() => void ai.ask(p)}>{p}</button>
              ))}
            </div>
          </div>
        )}
        {chat.messages.map((m) => (
          <div key={m.id} className={`msg ${m.role}`}>
            <div className="who" style={{ justifyContent: m.role === 'user' ? 'flex-end' : undefined }}>
              {m.role === 'user' ? <><User size={12} /> You</> : <><Bot size={12} /> PyTechie AI</>}
            </div>
            {m.role === 'user' ? (
              <div className="bubble">{m.display ?? m.content}</div>
            ) : (
              <div className={`bubble${m.streaming && !m.content ? ' typing' : ''}`}>
                <MessageBody text={m.content} streaming={m.streaming} />
                {m.streaming && m.content && <span className="typing" />}
                {m.error && (
                  <div className="row err" style={{ fontSize: 12.5, marginTop: 6 }}>
                    <CircleAlert size={13} /> {m.error}
                  </div>
                )}
              </div>
            )}
          </div>
        ))}
      </div>
      <div className="chat-input">
        {hasFile && (
          <div className="row" style={{ flexWrap: 'wrap', gap: 5 }}>
            <span className={`chip${chat.includeFile ? ' on' : ''}`} onClick={() => chat.set({ includeFile: !chat.includeFile })}>
              <FileCode2 size={11} /> {currentFile()?.split('/').pop()}
            </span>
            <span className={`chip${chat.includeSelection ? ' on' : ''}`} onClick={() => chat.set({ includeSelection: !chat.includeSelection })}>Selection</span>
            <span className="spacer" />
            <span className="chip" onClick={ai.explain}><Wand2 size={11} /> Explain</span>
            <span className="chip" onClick={ai.generateTests}>Tests</span>
            <span className="chip" onClick={ai.docstring}>Docs</span>
            <span className="chip" onClick={ai.refactor}>Refactor</span>
          </div>
        )}
        <textarea
          className="input"
          placeholder="Ask anything… (Enter to send, Shift+Enter for a new line)"
          value={chat.draft}
          onChange={(e) => chat.set({ draft: e.target.value })}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault()
              send()
            }
          }}
        />
        <div className="row">
          <span className="faint" style={{ fontSize: 11.5 }}>AI output can be wrong — review code before running it.</span>
          <span className="spacer" />
          {chat.busyId ? (
            <button className="btn small" onClick={ai.abort}><Square size={11} /> Stop</button>
          ) : (
            <button className="btn primary small" disabled={!chat.draft.trim()} onClick={send}><Send size={12} /> Send</button>
          )}
        </div>
      </div>
    </div>
  )
}
