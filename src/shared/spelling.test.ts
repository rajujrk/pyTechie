import { describe, expect, it } from 'vitest'
import { spellWords, splitIdentifier } from './spelling'

const words = (src: string, lang = 'python'): string[] => spellWords(src, lang).map((w) => `${w.kind}:${w.word}@${w.line}:${w.column}`)

describe('splitIdentifier', () => {
  it('splits snake_case, camelCase and acronyms', () => {
    expect(splitIdentifier('parse_HTTPResponse_fast').map((p) => p.part)).toEqual(['parse', 'HTTP', 'Response', 'fast'])
    expect(splitIdentifier('recieveData').map((p) => [p.part, p.offset])).toEqual([['recieve', 0], ['Data', 7]])
  })
})

describe('spellWords (Python)', () => {
  it('checks comments, docstrings, prose strings and defined names', () => {
    const src = [
      'def recieve_mesage(paylod, *args):  # handel the reqest',
      '    """Retrun the mesage."""',
      '    note = "teh value"',
      '    return paylod'
    ].join('\n')
    expect(words(src)).toEqual([
      'identifier:recieve@1:5',
      'identifier:mesage@1:13',
      'identifier:paylod@1:20',
      'comment:handel@1:39',
      'comment:the@1:46',
      'comment:reqest@1:50',
      'string:Retrun@2:8',
      'string:the@2:15',
      'string:mesage@2:19',
      'identifier:note@3:5',
      'string:teh@3:13',
      'string:value@3:17'
    ])
  })

  it('leaves out keys, f-string placeholders, bytes, URLs, code words and acronyms', () => {
    const src = [
      'x = data["usr_namee"]',
      'y = f"{valeu} is fine"',
      'z = b"garbaje text"',
      '# see https://exampel.com/pathh and kwargs json in HTTP',
      'for idx, itme in pairs: pass'
    ].join('\n')
    const got = words(src).map((w) => w.split('@')[0])
    expect(got).toContain('string:fine')
    expect(got).toContain('identifier:itme')
    for (const absent of ['namee', 'valeu', 'garbaje', 'exampel', 'pathh', 'kwargs', 'json', 'HTTP']) expect(got.join(' ')).not.toContain(absent)
  })

  it('follows docstrings over several lines', () => {
    expect(words('"""Firts line\nsecnd line\n"""\nvalue = 1')).toEqual(['string:Firts@1:4', 'string:line@1:10', 'string:secnd@2:1', 'string:line@2:7', 'identifier:value@4:1'])
  })
})

describe('spellWords (Markdown)', () => {
  it('checks prose, not code or links', () => {
    const md = 'A smal `codde` exampel [link](http://badd.url)\n```\nnott checked\n```\n    indentd code\nlast lien'
    expect(words(md, 'markdown')).toEqual(['text:smal@1:3', 'text:exampel@1:16', 'text:link@1:25', 'text:last@6:1', 'text:lien@6:6'])
  })
})
