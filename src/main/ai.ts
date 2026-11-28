import Anthropic from '@anthropic-ai/sdk'
import type { IpcMainInvokeEvent, WebContents } from 'electron'
import type { AiSettings } from '../shared/types'
import { getSecret, loadSettings } from './settings'
import { emit, shellEnv } from './util'

export interface ChatMessage {
  role: 'user' | 'assistant'
  content: string
}

const controllers = new Map<string, AbortController>()

// Models that accept server-side refusal fallbacks (`fallbacks: "default"`) and `output_config.effort`.
const FALLBACK_MODELS = /^claude-(fable-5-[12]|opus-5-5|opus-5$|sonnet-5-5)/
const EFFORT_MODELS = /^claude-(fable|mythos|opus-5|opus-4-[5-8]|sonnet-5|sonnet-4-6|haiku-5)/

function anthropicClient(): Anthropic {
  const apiKey = getSecret('anthropic') || shellEnv().ANTHROPIC_API_KEY
  return new Anthropic(apiKey ? { apiKey } : {})
}

function openaiBase(ai: AiSettings): string {
  if (ai.baseUrl) return ai.baseUrl.replace(/\/$/, '')
  if (ai.provider === 'ollama') return 'http://localhost:11434/v1'
  if (ai.provider === 'lmstudio') return 'http://localhost:1234/v1'
  return 'https://api.openai.com/v1'
}

function openaiHeaders(ai: AiSettings): Record<string, string> {
  const key = ai.provider === 'openai' ? getSecret('openai') || shellEnv().OPENAI_API_KEY : ''
  return { 'Content-Type': 'application/json', ...(key ? { Authorization: `Bearer ${key}` } : {}) }
}

function anthropicParams(model: string, effort: AiSettings['effort']): Record<string, unknown> {
  return {
    ...(EFFORT_MODELS.test(model) ? { output_config: { effort } } : {}),
    ...(FALLBACK_MODELS.test(model) ? { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' } : {})
  }
}

function friendlyError(e: unknown, ai: AiSettings): string {
  if (e instanceof Anthropic.AuthenticationError) return 'Anthropic rejected the API key. Update it in Settings → AI Assistant.'
  if (e instanceof Anthropic.PermissionDeniedError) return 'This API key has no access to the selected model.'
  if (e instanceof Anthropic.NotFoundError) return `Model "${ai.model}" was not found. Pick another model in Settings → AI Assistant.`
  if (e instanceof Anthropic.RateLimitError) return 'Rate limited by Anthropic — wait a moment and retry.'
  if (e instanceof Anthropic.APIConnectionError) return 'Could not reach the Anthropic API. Check your network connection.'
  if (e instanceof Anthropic.APIError) return `Anthropic API error ${e.status}: ${e.message}`
  const msg = e instanceof Error ? e.message : String(e)
  if (/Could not resolve authentication|apiKey/i.test(msg)) return 'No Anthropic API key configured. Add one in Settings → AI Assistant.'
  if (/ECONNREFUSED|fetch failed/i.test(msg) && ai.provider !== 'anthropic') return `Could not connect to ${openaiBase(ai)}. Is the ${ai.provider} server running?`
  return msg
}

async function chatAnthropic(wc: WebContents, id: string, ai: AiSettings, system: string, messages: ChatMessage[], signal: AbortSignal): Promise<void> {
  const stream = anthropicClient().beta.messages.stream(
    { model: ai.model, max_tokens: 64000, system, messages, ...anthropicParams(ai.model, ai.effort) } as Anthropic.Beta.MessageCreateParamsStreaming,
    { signal }
  )
  for await (const ev of stream) {
    if (ev.type === 'content_block_delta' && ev.delta.type === 'text_delta') emit(wc, 'ai:delta', { id, text: ev.delta.text })
  }
  const final = await stream.finalMessage()
  if (final.stop_reason === 'refusal') emit(wc, 'ai:delta', { id, text: '\n\n_The model declined this request._' })
  else if (final.stop_reason === 'max_tokens') emit(wc, 'ai:delta', { id, text: '\n\n_(response truncated at the output limit)_' })
}

async function chatOpenAI(wc: WebContents, id: string, ai: AiSettings, system: string, messages: ChatMessage[], signal: AbortSignal): Promise<void> {
  const res = await fetch(`${openaiBase(ai)}/chat/completions`, {
    method: 'POST',
    headers: openaiHeaders(ai),
    body: JSON.stringify({ model: ai.model, stream: true, messages: [{ role: 'system', content: system }, ...messages] }),
    signal
  })
  if (!res.ok || !res.body) throw new Error(`${ai.provider} error ${res.status}: ${(await res.text()).slice(0, 400)}`)
  const reader = res.body.getReader()
  const dec = new TextDecoder()
  let buf = ''
  for (;;) {
    const { value, done } = await reader.read()
    if (done) break
    buf += dec.decode(value, { stream: true })
    let i
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim()
      buf = buf.slice(i + 1)
      if (!line.startsWith('data:')) continue
      const data = line.slice(5).trim()
      if (data === '[DONE]') return
      try {
        const text = JSON.parse(data).choices?.[0]?.delta?.content
        if (text) emit(wc, 'ai:delta', { id, text })
      } catch {
        /* partial line */
      }
    }
  }
}

async function chat(wc: WebContents, id: string, system: string, messages: ChatMessage[]): Promise<void> {
  const ai = loadSettings().ai
  const ctrl = new AbortController()
  controllers.set(id, ctrl)
  try {
    if (ai.provider === 'anthropic') await chatAnthropic(wc, id, ai, system, messages, ctrl.signal)
    else await chatOpenAI(wc, id, ai, system, messages, ctrl.signal)
    emit(wc, 'ai:done', { id })
  } catch (e) {
    emit(wc, 'ai:done', { id, error: ctrl.signal.aborted ? undefined : friendlyError(e, ai), aborted: ctrl.signal.aborted })
  } finally {
    controllers.delete(id)
  }
}

/** One-shot completion (inline code completion, commit messages, naming). */
export async function complete(system: string, prompt: string, opts: { maxTokens?: number; completion?: boolean; signal?: AbortSignal } = {}): Promise<string> {
  const ai = loadSettings().ai
  const model = (opts.completion && ai.completionModel) || ai.model
  try {
    if (ai.provider === 'anthropic') {
      const msg = await anthropicClient().beta.messages.create({
        model,
        max_tokens: opts.maxTokens ?? 4096,
        system,
        messages: [{ role: 'user', content: prompt }],
        ...anthropicParams(model, 'low')
      } as Anthropic.Beta.MessageCreateParamsNonStreaming, { signal: opts.signal })
      if (msg.stop_reason === 'refusal') return ''
      return msg.content.map((b) => (b.type === 'text' ? b.text : '')).join('')
    }
    const res = await fetch(`${openaiBase(ai)}/chat/completions`, {
      method: 'POST',
      headers: openaiHeaders(ai),
      body: JSON.stringify({ model, messages: [{ role: 'system', content: system }, { role: 'user', content: prompt }], max_tokens: opts.maxTokens ?? 4096 }),
      signal: opts.signal
    })
    if (!res.ok) throw new Error(`${ai.provider} error ${res.status}`)
    const j = (await res.json()) as { choices: Array<{ message: { content: string } }> }
    return j.choices?.[0]?.message?.content ?? ''
  } catch (e) {
    throw new Error(friendlyError(e, ai))
  }
}

async function listModels(): Promise<string[]> {
  const ai = loadSettings().ai
  try {
    if (ai.provider === 'anthropic') {
      const ids: string[] = []
      for await (const m of anthropicClient().models.list()) ids.push(m.id)
      return ids
    }
    const res = await fetch(`${openaiBase(ai)}/models`, { headers: openaiHeaders(ai) })
    if (!res.ok) throw new Error(`${ai.provider} error ${res.status}`)
    return ((await res.json()) as { data: Array<{ id: string }> }).data.map((m) => m.id)
  } catch (e) {
    throw new Error(friendlyError(e, ai))
  }
}

const stripFences = (s: string): string => s.replace(/^```[\w-]*\n?/, '').replace(/\n?```\s*$/, '')

export const handlers = {
  'ai:chat': (e: IpcMainInvokeEvent, id: string, system: string, messages: ChatMessage[]) => {
    void chat(e.sender, id, system, messages)
  },
  'ai:abort': (_e: IpcMainInvokeEvent, id: string) => controllers.get(id)?.abort(),
  'ai:complete': (_e: IpcMainInvokeEvent, system: string, prompt: string, maxTokens?: number) => complete(system, prompt, { maxTokens }),
  'ai:inline': async (_e: IpcMainInvokeEvent, path: string, prefix: string, suffix: string, id?: string) => {
    const system =
      'You are a code completion engine inside a Python IDE. Reply with ONLY the exact text to insert at <CURSOR> — no explanations, no markdown fences, no repetition of the surrounding code. Keep it short: finish the current statement or block. Reply with an empty message if nothing fits.'
    const prompt = `File: ${path}\n\n${prefix.slice(-4000)}<CURSOR>${suffix.slice(0, 1500)}`
    // abortable via ai:abort: the editor cancels a suggestion as soon as the user keeps typing
    const ctrl = new AbortController()
    if (id) controllers.set(id, ctrl)
    try {
      return stripFences(await complete(system, prompt, { maxTokens: 2048, completion: true, signal: ctrl.signal }))
    } finally {
      if (id) controllers.delete(id)
    }
  },
  'ai:models': () => listModels()
}
