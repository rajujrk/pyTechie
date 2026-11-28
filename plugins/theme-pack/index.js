// Theme Pack — registers additional UI + editor themes.
pytechie.registerTheme({
  id: 'nordic-frost',
  name: 'Nordic Frost',
  dark: true,
  vars: {
    bg: '#20242c', panel: '#272c36', 'panel-2': '#2c323d', elev: '#323946', border: '#343b48', 'border-strong': '#434c5e',
    text: '#e5e9f0', 'text-dim': '#a3adc2', 'text-faint': '#6f7a90', accent: '#88c0d0', 'accent-2': '#b48ead', 'accent-fg': '#1d2a30',
    hover: 'rgba(255,255,255,0.05)', selected: 'rgba(136,192,208,0.16)', 'selected-strong': 'rgba(136,192,208,0.3)',
    danger: '#bf616a', warn: '#ebcb8b', ok: '#a3be8c', info: '#81a1c1', 'editor-bg': '#242933', shadow: '0 12px 40px rgba(0,0,0,0.5)'
  },
  editor: {
    base: 'vs-dark', bg: '#242933', fg: '#e5e9f0', lineHl: '#2b313c', selection: '#3b4455',
    tokens: { keyword: '81a1c1', string: 'a3be8c', number: 'b48ead', comment: '6f7a90', type: '8fbcbb', function: '88c0d0', decorator: 'd08770', variable: 'e5e9f0', operator: '81a1c1', constant: 'ebcb8b' }
  }
})

pytechie.registerTheme({
  id: 'paper',
  name: 'Paper',
  dark: false,
  vars: {
    bg: '#efece4', panel: '#fbfaf6', 'panel-2': '#f4f1ea', elev: '#ffffff', border: '#e3ded2', 'border-strong': '#d3ccbc',
    text: '#2b2a27', 'text-dim': '#6b665c', 'text-faint': '#9a9486', accent: '#c4553a', 'accent-2': '#3a6fc4', 'accent-fg': '#ffffff',
    hover: 'rgba(0,0,0,0.04)', selected: 'rgba(196,85,58,0.12)', 'selected-strong': 'rgba(196,85,58,0.22)',
    danger: '#c03a3a', warn: '#a36a00', ok: '#3d8a4a', info: '#3a6fc4', 'editor-bg': '#fbfaf6', shadow: '0 12px 40px rgba(60,50,30,0.18)'
  },
  editor: {
    base: 'vs', bg: '#fbfaf6', fg: '#2b2a27', lineHl: '#f2efe6', selection: '#f1dccf',
    tokens: { keyword: 'a33a8c', string: '3d7a3d', number: 'b05a1a', comment: '9a9486', type: '1f6f8b', function: '3a5fc4', decorator: '9a6700', variable: '2b2a27', operator: '5a5a5a', constant: 'b05a1a' }
  }
})
