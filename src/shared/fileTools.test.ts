import { describe, expect, it } from 'vitest'
import { copyrightComment, watcherCommand, withCopyright } from './fileTools'

describe('copyright', () => {
  const header = copyrightComment('Copyright (c) $year $project\n\nAll rights reserved.', { year: 2026, project: 'Shop' })
  it('fills the variables and comments each line', () => {
    expect(header).toBe('# Copyright (c) 2026 Shop\n#\n# All rights reserved.\n')
  })
  it('goes after a shebang and encoding line, before the code', () => {
    expect(withCopyright('#!/usr/bin/env python3\n# -*- coding: utf-8 -*-\nimport os\n', header)).toBe(
      '#!/usr/bin/env python3\n# -*- coding: utf-8 -*-\n# Copyright (c) 2026 Shop\n#\n# All rights reserved.\n\nimport os\n'
    )
    expect(withCopyright('', header)).toBe(header)
  })
  it('replaces an earlier copyright comment, but not other comments', () => {
    expect(withCopyright('# Copyright (c) 2020 Old\n\n"""Doc."""\n', header)).toBe(header + '\n"""Doc."""\n')
    expect(withCopyright('# a note\nx = 1\n', header)).toBe(header + '\n# a note\nx = 1\n')
  })
})

describe('watcherCommand', () => {
  it('fills the macros with quoted values', () => {
    expect(watcherCommand('ruff format $FilePath$ && echo $FileNameWithoutExtension$ $FileRelativePath$ $Other$', "/p/my dir/it's.py", '/p')).toBe(
      "ruff format '/p/my dir/it'\\''s.py' && echo 'it'\\''s' 'my dir/it'\\''s.py' $Other$"
    )
  })
  it('quotes for cmd.exe on Windows', () => {
    expect(watcherCommand('ruff format $FilePath$ $FileName$', 'C:/p/my dir/a"b.py', 'C:/p', true)).toBe('ruff format "C:\\p\\my dir\\a""b.py" "a""b.py"')
  })
})
