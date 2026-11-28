import { describe, expect, it } from 'vitest'
import { dataSourceUrl, formatRows, isReadOnlyStatement, quoteIdent, splitStatements, statementAt } from './db'

describe('formatRows and quoteIdent', () => {
  const cols = ['id', 'name']
  const rows = [[1, 'a,"b"'], [2, null]]
  it('formats CSV with quoting and SQL with NULL/escaping', () => {
    expect(formatRows('csv', cols, rows)).toBe('id,name\n1,"a,""b"""\n2,')
    expect(formatRows('sql', cols, [[1, "it's"], [2, null]], 't')).toBe("INSERT INTO t (id, name) VALUES (1, 'it''s');\nINSERT INTO t (id, name) VALUES (2, NULL);")
    expect(JSON.parse(formatRows('json', cols, rows))[1]).toEqual({ id: 2, name: null })
    expect(formatRows('markdown', cols, rows).split('\n')[3]).toBe('| 2 | NULL |')
  })
  it('quotes identifiers per dialect', () => {
    expect(quoteIdent('postgres', 'a"b')).toBe('"a""b"')
    expect(quoteIdent('mysql', 'a`b')).toBe('`a``b`')
    expect(quoteIdent('mssql', 'a]b')).toBe('[a]]b]')
  })
})

describe('splitStatements', () => {
  it('splits on semicolons outside quotes and comments', () => {
    const sql = "select 'a;b' as x; -- c;d\nselect \"q;\" from t; /* x;y */ update t set a = 1"
    expect(splitStatements(sql).map((s) => s.text)).toEqual(["select 'a;b' as x", '-- c;d\nselect "q;" from t', '/* x;y */ update t set a = 1'])
  })

  it('keeps dollar-quoted function bodies intact', () => {
    const sql = 'create function f() returns int as $$ begin return 1; end; $$ language plpgsql; select f();'
    const parts = splitStatements(sql)
    expect(parts).toHaveLength(2)
    expect(parts[0].text.endsWith('language plpgsql')).toBe(true)
  })

  it('drops comment-only fragments and reports offsets', () => {
    const sql = 'select 1;\n-- only a comment\n;  select 2'
    const parts = splitStatements(sql)
    expect(parts.map((p) => p.text)).toEqual(['select 1', 'select 2'])
    expect(sql.slice(parts[1].start, parts[1].end)).toBe('select 2')
  })
})

describe('statementAt', () => {
  it('finds the statement under the caret', () => {
    const sql = 'select 1;\nselect 2;\nselect 3'
    expect(statementAt(sql, sql.indexOf('2'))?.text).toBe('select 2')
    expect(statementAt(sql, sql.length)?.text).toBe('select 3')
  })
})

describe('read-only guard and URLs', () => {
  it('allows queries and blocks writes', () => {
    expect(isReadOnlyStatement('  -- hi\nSELECT * FROM t')).toBe(true)
    expect(isReadOnlyStatement('with x as (select 1) select * from x')).toBe(true)
    expect(isReadOnlyStatement('delete from t')).toBe(false)
  })
  it('never puts a password in the display URL', () => {
    expect(dataSourceUrl({ id: '1', name: 'pg', kind: 'postgresql', scope: 'project', host: 'db', user: 'me', database: 'app' })).toBe('postgresql://me@db:5432/app')
  })
})
