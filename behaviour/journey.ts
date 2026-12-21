import { test, expect } from 'bun:test'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

const read = (file: string) => readFileSync(join(import.meta.dir, file), 'utf8')
const scenarios = new Map<string, { title: string; steps: string[] }>()
// This suite uses one tag per scenario and three explicit steps. Reject unsupported syntax.
for (const file of readdirSync(import.meta.dir).filter(name => name.endsWith('.feature'))) {
  const lines = read(file).split(/\r?\n/).map(line => line.trim()).filter(Boolean)
  if (!lines.shift()?.match(/^Feature: .+/)) throw Error(file)
  while (lines.length) {
    const id = lines.shift()!.match(/^@(UC-[A-Z]+-\d+)$/)?.[1]
    const title = lines.shift()?.match(/^Scenario: (.+)/)?.[1]
    const steps = lines.splice(0, 3)
    if (!id || !title || scenarios.has(id) ||
        !['Given', 'When', 'Then'].every((word, i) => steps[i]?.startsWith(word + ' '))) {
      throw Error('Invalid or duplicate scenario in ' + file + ': ' + title)
    }
    scenarios.set(id, { title, steps })
  }
}

// Each fixture owns its bindings. Pass results between steps without global scenario state.
type Step<A, R> = [string, (input: A) => Promise<R>]
export function journey<G, W>(id: string, given: Step<void, G>, when: Step<G, W>, then: Step<W, void>) {
  const scenario = scenarios.get(id)
  if (!scenario) throw Error('Missing scenario ' + id)
  test(id + ' ' + scenario.title, async () => {
    expect(scenario.steps).toEqual([given[0], when[0], then[0]])
    await then[1](await when[1](await given[1]()))
  })
}

export function checkCoverage() {
  const known = [...read('../docs/use-cases.md').matchAll(/\*\*(UC-[A-Z]+-\d+)\*\*/g)].map(m => m[1]!)
  const bound = new Bun.Glob('**/*.test.{ts,tsx}').scanSync({ cwd: join(import.meta.dir, '../test') })
  const ids = [...bound].flatMap(file => [...read('../test/' + file).matchAll(/^\s*journey\('([^']+)'/gm)].map(m => m[1]!))
  expect(known.length).toBeGreaterThan(0)
  expect([...scenarios.keys()].sort()).toEqual(known.sort())
  expect(ids.sort()).toEqual(known)
}
