import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { buildDir, forgetBuilds } from '../compile/build.ts'
import { forgetChecks } from '../compile/check.ts'
import { forgetAllProposals } from '../proposals.ts'
import { forgetReview } from '../review.ts'

/**
 * A paper, and an engine that is not one: a `tectonic` of a few lines of shell,
 * first on PATH, that stops where LaTeX would on the two mistakes of #90 — a
 * heading whose brace is not closed, a list without `\item` — and on an
 * `\includegraphics` of a file that is not there. It writes down every run and
 * the folder it was made in, and finishes none while it is held (`hold`): how
 * long a run takes is then the test's to say, and not the machine's.
 */
const FAKE = `#!/bin/sh
while [ $# -gt 1 ]; do
  if [ "$1" = "--outdir" ]; then OUT="$2"; fi
  shift
done
case "$OUT" in */check/*) LOG="\${OUT%/check/*}/runs";; *) LOG="$OUT/../runs";; esac
echo "$(/bin/pwd)" >> "$LOG"
while [ -e "\${LOG%runs}hold" ]; do /bin/sleep 0.01; done
ALL="$OUT/all.tex"
/bin/cat "$1" > "$ALL"
for F in $(/usr/bin/sed -n 's/.*\\\\input{\\([a-z/]*\\)}.*/\\1/p' "$1"); do /bin/cat "$F.tex" >> "$ALL" || exit 1; done
if /usr/bin/grep -q SLOW "$ALL"; then /bin/sleep 2; fi
for F in $(/usr/bin/sed -n 's/.*includegraphics{\\([^}]*\\)}.*/\\1/p' "$ALL"); do
  if [ ! -r "$F" ]; then echo "error: main.tex:4: LaTeX Error: File \\\`$F' not found." >&2; exit 1; fi
done
if /usr/bin/grep -q OFFLINE "$ALL"; then echo 'warning: failure fetching "tikz.sty" from network (3/3)' >&2; echo "error: main.tex:1: ! LaTeX Error: File \\\`tikz.sty' not found." >&2; exit 1; fi
if [ "$(/usr/bin/tr -cd '{' < "$ALL" | /usr/bin/wc -c)" != "$(/usr/bin/tr -cd '}' < "$ALL" | /usr/bin/wc -c)" ]; then
  echo "error: main.tex:3: Paragraph ended before \\\\@ssect was complete." >&2; exit 1
fi
if /usr/bin/grep -q 'begin{itemize}' "$ALL" && ! /usr/bin/grep -q '.item ' "$ALL"; then
  echo "error: main.tex:7: LaTeX Error: Something's wrong--perhaps a missing \\\\item." >&2; exit 1
fi
/bin/cat "$ALL" > "$OUT/main.pdf"
exit 0
`

export interface Desk {
  project: string
  paper: string
  epic: string
  /** Every run so far, as the folder it was made in. */
  runs(): string[]
  disk(file?: string): string
  write(file: string, text: string): void
  /** No run finishes from now on, until it is let go. */
  hold(): void
  letGo(): void
  close(): Promise<void>
}

/** A scratch project with the fixture paper in it, and the engine on PATH. */
export function desk(): Desk {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'kehikko-paper-check-')))
  const project = join(root, 'work')
  const epic = 'a-paper'
  const paper = join(project, '.kehikot', 'paper', epic)
  mkdirSync(paper, { recursive: true })
  cpSync(join(import.meta.dirname, 'fixtures', 'compiles'), paper, { recursive: true })
  const bin = join(root, 'bin')
  mkdirSync(bin)
  writeFileSync(join(bin, 'tectonic'), FAKE)
  chmodSync(join(bin, 'tectonic'), 0o755)
  const pathWas = process.env.PATH
  process.env.PATH = `${bin}:${pathWas ?? ''}`
  forgetAllProposals()
  forgetReview(project, epic)
  const log = join(buildDir(paper), 'runs')
  const held = join(buildDir(paper), 'hold')
  return {
    project,
    paper,
    epic,
    runs: () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').filter(Boolean) : []),
    disk: (file = 'main.tex') => readFileSync(join(paper, file), 'utf8'),
    write: (file, text) => writeFileSync(join(paper, file), text),
    hold() {
      mkdirSync(buildDir(paper), { recursive: true })
      writeFileSync(held, '')
    },
    letGo: () => rmSync(held, { force: true }),
    async close() {
      rmSync(held, { force: true })
      forgetBuilds()
      await forgetChecks()
      process.env.PATH = pathWas
      forgetAllProposals()
      forgetReview(project, epic)
      rmSync(buildDir(paper), { recursive: true, force: true })
      rmSync(root, { recursive: true, force: true })
    },
  }
}

/** Ask until it answers something, or say what it last answered. */
export async function until<T>(ask: () => T | null | undefined | false, ms = 8000): Promise<T> {
  const end = Date.now() + ms
  for (;;) {
    const got = ask()
    if (got) return got
    if (Date.now() > end) throw new Error('it never came to that')
    await new Promise((done) => setTimeout(done, 15))
  }
}
