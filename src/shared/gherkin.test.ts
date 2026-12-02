import { describe, expect, it } from 'vitest'
import { featureSteps, findDefinition, stepRegex, type StepDef } from './gherkin'

const FEATURE = `Feature: Cart
  Background:
    Given an empty cart

  Scenario: Add
    Given the cart has 3 items
    And a note:
      """
      Given not a step
      """
    When I add "apple"
      | qty |
      | 2   |
    Then the total is 12 euros
    But no discount

  Scenario Outline: Many
    Given the cart has <n> items
    * I pay
    Examples:
      | n |
      | 1 |
      | 5 |
`

const def = (keyword: StepDef['keyword'], pattern: string): StepDef => ({ keyword, pattern, text: pattern, kind: 'parse', framework: 'behave', path: '/s.py', line: 1, function: 'step_impl' })

describe('featureSteps', () => {
  it('reads steps, the type of And / But / *, and skips doc strings and tables', () => {
    const steps = featureSteps(FEATURE)
    expect(steps.map((s) => [s.line, s.keyword, s.type, s.text])).toEqual([
      [3, 'Given', 'given', 'an empty cart'],
      [6, 'Given', 'given', 'the cart has 3 items'],
      [7, 'And', 'given', 'a note:'],
      [11, 'When', 'when', 'I add "apple"'],
      [14, 'Then', 'then', 'the total is 12 euros'],
      [15, 'But', 'then', 'no discount'],
      [18, 'Given', 'given', 'the cart has <n> items'],
      [19, '*', 'given', 'I pay']
    ])
    expect(steps[1].column).toBe(11)
    expect(steps[6].variants).toEqual(['the cart has 1 items', 'the cart has 5 items'])
  })
})

describe('findDefinition', () => {
  it('matches by keyword and pattern, every outline variant', () => {
    const steps = featureSteps(FEATURE)
    const count = def('given', 'the\\ cart\\ has\\ (-?\\d+)\\ items')
    const total = def('then', 'the total is (?P<total>\\d+) euros')
    const generic = def('step', 'I\\ pay')
    const defs = [count, total, generic]
    expect(findDefinition(steps[1], defs)).toBe(count)
    expect(findDefinition(steps[6], defs)).toBe(count)
    expect(findDefinition(steps[4], defs)).toBe(total)
    expect(findDefinition(steps[7], defs)).toBe(generic)
    expect(findDefinition(steps[0], defs)).toBeNull()
    expect(findDefinition({ ...steps[1], type: 'when' }, defs)).toBeNull() // a Given pattern does not define a When
  })

  it('converts Python regex syntax', () => {
    expect(stepRegex('(?i)the (?P<x>\\w+) is (?P=x)')!.test('THE cat is cat')).toBe(true)
    expect(stepRegex('unclosed (')).toBeNull()
  })
})
