import type * as Monaco from 'monaco-editor'

export interface UiTheme {
  id: string
  name: string
  dark: boolean
  vars: Record<string, string>
  editor: { base: 'vs' | 'vs-dark'; bg: string; fg: string; lineHl: string; selection: string; tokens: Record<string, string> }
}

const darkTokens = {
  keyword: 'c792ea',
  string: 'a5d6a7',
  number: 'f7a26b',
  comment: '6b7489',
  type: '7fd3e6',
  function: '82aaff',
  decorator: 'e9c46a',
  variable: 'd7dae0',
  operator: '89ddff',
  constant: 'f78c6c'
}

export const THEMES: UiTheme[] = [
  {
    id: 'pytechie-dark',
    name: 'PyTechie Dark',
    dark: true,
    vars: {
      bg: '#0e1014',
      panel: '#161920',
      'panel-2': '#1b1f27',
      elev: '#222733',
      border: '#262b36',
      'border-strong': '#343a48',
      text: '#d7dae0',
      'text-dim': '#8a92a3',
      'text-faint': '#5d6577',
      accent: '#3dd6b5',
      'accent-2': '#8b7cf6',
      'accent-fg': '#06231d',
      hover: 'rgba(255,255,255,0.055)',
      selected: 'rgba(61,214,181,0.16)',
      'selected-strong': 'rgba(61,214,181,0.28)',
      danger: '#f0616d',
      warn: '#e9b44c',
      ok: '#4fc38a',
      info: '#5aa7ff',
      'editor-bg': '#12151b',
      shadow: '0 12px 40px rgba(0,0,0,0.55)'
    },
    editor: { base: 'vs-dark', bg: '#12151b', fg: '#d7dae0', lineHl: '#1a1e27', selection: '#2c3a4f', tokens: darkTokens }
  },
  {
    id: 'midnight',
    name: 'Midnight Indigo',
    dark: true,
    vars: {
      bg: '#080b16',
      panel: '#0e1324',
      'panel-2': '#121831',
      elev: '#18203d',
      border: '#1b2342',
      'border-strong': '#26305a',
      text: '#d6dcf5',
      'text-dim': '#8690b8',
      'text-faint': '#566089',
      accent: '#60a5fa',
      'accent-2': '#c084fc',
      'accent-fg': '#04122a',
      hover: 'rgba(255,255,255,0.05)',
      selected: 'rgba(96,165,250,0.16)',
      'selected-strong': 'rgba(96,165,250,0.3)',
      danger: '#fb7185',
      warn: '#fbbf24',
      ok: '#34d399',
      info: '#60a5fa',
      'editor-bg': '#0b1020',
      shadow: '0 12px 40px rgba(0,0,0,0.6)'
    },
    editor: { base: 'vs-dark', bg: '#0b1020', fg: '#d6dcf5', lineHl: '#121a33', selection: '#26356a', tokens: { ...darkTokens, keyword: 'c084fc', function: '7dd3fc', string: '86efac' } }
  },
  {
    id: 'solar-ember',
    name: 'Solar Ember',
    dark: true,
    vars: {
      bg: '#14110e',
      panel: '#1c1814',
      'panel-2': '#221d18',
      elev: '#2b251f',
      border: '#2e2721',
      'border-strong': '#40362d',
      text: '#ece2d6',
      'text-dim': '#a8998a',
      'text-faint': '#75685b',
      accent: '#f2a65a',
      'accent-2': '#e76f51',
      'accent-fg': '#2a1504',
      hover: 'rgba(255,240,220,0.05)',
      selected: 'rgba(242,166,90,0.16)',
      'selected-strong': 'rgba(242,166,90,0.3)',
      danger: '#ef6f6c',
      warn: '#f4c95d',
      ok: '#8fbf7f',
      info: '#7fb4d9',
      'editor-bg': '#181410',
      shadow: '0 12px 40px rgba(0,0,0,0.55)'
    },
    editor: { base: 'vs-dark', bg: '#181410', fg: '#ece2d6', lineHl: '#211c17', selection: '#3d3226', tokens: { ...darkTokens, keyword: 'f2a65a', function: 'f4c95d', string: 'b5c98a', type: '8ecae6' } }
  },
  {
    id: 'pytechie-light',
    name: 'PyTechie Light',
    dark: false,
    vars: {
      bg: '#e9ecf1',
      panel: '#ffffff',
      'panel-2': '#f6f7f9',
      elev: '#ffffff',
      border: '#e1e4ea',
      'border-strong': '#cfd4dc',
      text: '#1d2129',
      'text-dim': '#5d6574',
      'text-faint': '#8b93a2',
      accent: '#0f9d84',
      'accent-2': '#6c5ce7',
      'accent-fg': '#ffffff',
      hover: 'rgba(0,0,0,0.045)',
      selected: 'rgba(15,157,132,0.12)',
      'selected-strong': 'rgba(15,157,132,0.22)',
      danger: '#d63c4a',
      warn: '#b7791f',
      ok: '#1e9e5a',
      info: '#2f6fe0',
      'editor-bg': '#ffffff',
      shadow: '0 12px 40px rgba(20,30,50,0.18)'
    },
    editor: {
      base: 'vs',
      bg: '#ffffff',
      fg: '#1d2129',
      lineHl: '#f3f6fa',
      selection: '#cfe3ff',
      tokens: { keyword: '7c3aed', string: '0b7a3e', number: 'c2410c', comment: '8b93a2', type: '0e7490', function: '1d4ed8', decorator: 'a16207', variable: '1d2129', operator: '0369a1', constant: 'b45309' }
    }
  }
]

const extraThemes: UiTheme[] = []
export const registerTheme = (t: UiTheme): void => {
  extraThemes.push(t)
}
export const allThemes = (): UiTheme[] => [...THEMES, ...extraThemes]
export const themeById = (id: string): UiTheme => allThemes().find((t) => t.id === id) ?? THEMES[0]

export function applyTheme(id: string, monaco?: typeof Monaco): UiTheme {
  const t = themeById(id)
  const root = document.documentElement
  for (const [k, v] of Object.entries(t.vars)) root.style.setProperty(`--${k}`, v)
  root.dataset.theme = t.dark ? 'dark' : 'light'
  if (monaco) {
    const tk = t.editor.tokens
    monaco.editor.defineTheme(t.id, {
      base: t.editor.base,
      inherit: true,
      rules: [
        { token: 'keyword', foreground: tk.keyword },
        { token: 'keyword.python', foreground: tk.keyword },
        { token: 'string', foreground: tk.string },
        { token: 'string.escape', foreground: tk.operator },
        { token: 'number', foreground: tk.number },
        { token: 'comment', foreground: tk.comment, fontStyle: 'italic' },
        { token: 'type', foreground: tk.type },
        { token: 'type.identifier', foreground: tk.type },
        { token: 'identifier', foreground: tk.variable },
        { token: 'delimiter', foreground: tk.variable },
        { token: 'operator', foreground: tk.operator },
        { token: 'tag', foreground: tk.decorator },
        { token: 'attribute.name', foreground: tk.function },
        { token: 'attribute.value', foreground: tk.string },
        { token: 'metatag', foreground: tk.decorator },
        { token: 'constant', foreground: tk.constant }
      ],
      colors: {
        'editor.background': t.editor.bg,
        'editor.foreground': t.editor.fg,
        'editor.lineHighlightBackground': t.editor.lineHl,
        'editor.lineHighlightBorder': '#00000000',
        'editor.selectionBackground': t.editor.selection,
        'editorLineNumber.foreground': t.dark ? '#4a5263' : '#a6adba',
        'editorLineNumber.activeForeground': t.vars.text,
        'editorGutter.background': t.editor.bg,
        'editorIndentGuide.background1': t.dark ? '#ffffff0f' : '#0000000f',
        'editorWidget.background': t.vars.elev,
        'editorWidget.border': t.vars['border-strong'],
        'editorSuggestWidget.background': t.vars.elev,
        'editorSuggestWidget.border': t.vars['border-strong'],
        'editorSuggestWidget.selectedBackground': t.dark ? '#2a3242' : '#e3ecfb',
        'editorHoverWidget.background': t.vars.elev,
        'editorHoverWidget.border': t.vars['border-strong'],
        'scrollbarSlider.background': t.dark ? '#ffffff14' : '#0000001a',
        'scrollbarSlider.hoverBackground': t.dark ? '#ffffff24' : '#0000002a',
        'minimap.background': t.editor.bg,
        'editorCursor.foreground': t.vars.accent,
        'editorBracketMatch.background': t.dark ? '#3dd6b522' : '#0f9d8422',
        'editorBracketMatch.border': '#00000000',
        'diffEditor.insertedTextBackground': t.dark ? '#4fc38a22' : '#1e9e5a22',
        'diffEditor.removedTextBackground': t.dark ? '#f0616d22' : '#d63c4a22'
      }
    })
    monaco.editor.setTheme(t.id)
  }
  return t
}
