import { describe, expect, it } from 'vitest'
import { coverageArgs, coverageSummary, findFileLinks, lineChanges, parseContainers, parseGitStatus, parseJunit, pipName, splitArgs } from './parse'

describe('parseGitStatus', () => {
  const head = (h: string): ReturnType<typeof parseGitStatus> => parseGitStatus(`## ${h}\0`)
  it('reads branch, upstream and ahead/behind', () => {
    expect(head('main...origin/main [ahead 1, behind 2]')).toMatchObject({ branch: 'main', upstream: 'origin/main', ahead: 1, behind: 2 })
    expect(head('dev...origin/dev [behind 3]')).toMatchObject({ branch: 'dev', ahead: 0, behind: 3 })
  })
  it('keeps dots in branch names', () => {
    expect(head('release/1.2')).toMatchObject({ branch: 'release/1.2', upstream: undefined })
    expect(head('v1.2-fix...origin/v1.2-fix [ahead 4]')).toMatchObject({ branch: 'v1.2-fix', upstream: 'origin/v1.2-fix', ahead: 4 })
  })
  it('handles gone upstreams, unborn and detached HEAD', () => {
    expect(head('main...origin/main [gone]')).toMatchObject({ branch: 'main', upstream: 'origin/main', ahead: 0, behind: 0 })
    expect(head('No commits yet on main').branch).toBe('main')
    expect(head('HEAD (no branch)').branch).toBe('HEAD')
  })
  it('parses files and skips rename sources', () => {
    const s = parseGitStatus('## main\0R  new.py\0old.py\0 M a.py\0?? b.py\0A  c.py\0')
    expect(s.files).toEqual([
      { path: 'new.py', index: 'R', worktree: ' ' },
      { path: 'a.py', index: ' ', worktree: 'M' },
      { path: 'b.py', index: '?', worktree: '?' },
      { path: 'c.py', index: 'A', worktree: ' ' }
    ])
  })
})

describe('parseJunit', () => {
  it('parses passed, failed and skipped cases', () => {
    const xml = `<?xml version="1.0"?><testsuites><testsuite name="pytest" tests="3">
      <testcase classname="tests.test_m" name="test_ok" file="tests/test_m.py" line="3" time="0.01"/>
      <testcase classname="tests.test_m" name="test_bad" time="0.2"><failure message="assert 1 == 2">E  assert 1 == 2 &amp; more</failure></testcase>
      <testcase classname="tests.test_m" name="test_skip" time="0"><skipped message="nope"/></testcase>
    </testsuite></testsuites>`
    const r = parseJunit(xml)
    expect(r.map((t) => t.status)).toEqual(['passed', 'failed', 'skipped'])
    expect(r[0].line).toBe(4)
    expect(r[1].message).toBe('assert 1 == 2')
    expect(r[1].details).toContain('& more')
    expect(r[2].message).toBe('nope')
  })
})

describe('findFileLinks', () => {
  it('finds traceback frames', () => {
    const l = findFileLinks('  File "/tmp/a.py", line 12, in <module>')
    expect(l).toEqual([{ start: 2, end: 27, path: '/tmp/a.py', line: 12 }])
  })
  it('finds path:line:col references', () => {
    const l = findFileLinks('src/app.py:3:5: F401 unused')
    expect(l[0]).toMatchObject({ path: 'src/app.py', line: 3, column: 5 })
  })
})

describe('lineChanges', () => {
  it('detects added, modified and deleted lines', () => {
    expect(lineChanges('a\nb\nc', 'a\nb\nX\nc')).toEqual([{ kind: 'added', start: 3, end: 3 }])
    expect(lineChanges('a\nb\nc', 'a\nB\nc')).toEqual([{ kind: 'modified', start: 2, end: 2 }])
    expect(lineChanges('a\nb\nc', 'a\nc')).toEqual([{ kind: 'deleted', start: 1, end: 1 }])
    expect(lineChanges('same', 'same')).toEqual([])
  })
})

describe('helpers', () => {
  it('maps import names to pip names', () => {
    expect(pipName('sklearn')).toBe('scikit-learn')
    expect(pipName('torch')).toBe('torch')
  })
  it('splits args with quotes', () => {
    expect(splitArgs(`--lr 0.1 "my file.csv" 'x y'`)).toEqual(['--lr', '0.1', 'my file.csv', 'x y'])
  })
})

describe('parseContainers', () => {
  it('reads compose project labels, first name and state', () => {
    const out = [
      '{"ID":"abc","Names":"web,alias","Image":"nginx","State":"running","Status":"Up 5 minutes","Ports":"0.0.0.0:80->80/tcp","Labels":"a=b,com.docker.compose.project=shop,com.docker.compose.service=web"}',
      'WARNING: not json',
      '{"ID":"def","Names":"cache","Image":"redis","Status":"Exited (0) 2 hours ago","Labels":""}',
      ''
    ].join('\n')
    const [web, cache] = parseContainers(out)
    expect(web).toMatchObject({ id: 'abc', name: 'web', state: 'running', project: 'shop', ports: '0.0.0.0:80->80/tcp', hostPorts: [80], health: undefined })
    expect(cache).toMatchObject({ name: 'cache', state: 'exited', project: undefined, hostPorts: [] })
  })
  it('reads health and de-duplicates IPv4/IPv6 host ports', () => {
    const [c] = parseContainers('{"ID":"x","Names":"db","Image":"pg","State":"running","Status":"Up 1 minute (healthy)","HealthStatus":"healthy","Ports":"0.0.0.0:5432->5432/tcp, [::]:5432->5432/tcp, 127.0.0.1:9187->9187/tcp"}')
    expect(c).toMatchObject({ health: 'healthy', hostPorts: [5432, 9187] })
  })
  it('infers running from Status when State is missing', () => {
    expect(parseContainers('{"ID":"x","Names":"n","Image":"i","Status":"Up 3 seconds"}')[0].state).toBe('running')
  })
})

describe('coverage', () => {
  it('wraps script, module and pytest command lines in coverage run', () => {
    const pre = ['-m', 'coverage', 'run', '--data-file', '/tmp/d', '--source', '/p', '--omit', '*/.venv/*,*/venv/*,*/site-packages/*']
    expect(coverageArgs(['-u', '/p/main.py', 'x'], '/tmp/d', '/p')).toEqual([...pre, '/p/main.py', 'x'])
    expect(coverageArgs(['-u', '-m', 'pkg.mod'], '/tmp/d', '/p')).toEqual([...pre, '-m', 'pkg.mod'])
    expect(coverageArgs(['-m', 'pytest', 'tests', '-v'], '/tmp/d', '/p')).toEqual([...pre, '-m', 'pytest', 'tests', '-v'])
  })
  it('keys the report by absolute path', () => {
    const f = { executed_lines: [1, 2], missing_lines: [3], summary: { percent_covered: 66.7, num_statements: 3, covered_lines: 2 } }
    const r = coverageSummary({ files: { 'main.py': f, './lib/a.py': f, '/abs/b.py': f }, totals: { percent_covered: 66.7 } }, '/p/')
    expect(Object.keys(r.files)).toEqual(['/p/main.py', '/p/lib/a.py', '/abs/b.py'])
    expect(r.files['/p/main.py']).toEqual({ executed: [1, 2], missing: [3], percent: 66.7, statements: 3, covered: 2 })
    expect(r.total).toBe(66.7)
  })
})
