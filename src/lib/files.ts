/**
 * Every file of a paper: `main.tex`'s own, in the order it reaches them, then the files of the
 * paper's other builds (`others`, #71) — a submission's `main_tuni.tex` and what it loads. Spelled
 * once, for the server's checks and the page's lists alike.
 */
export function filesOf(paper: { files: readonly string[]; others?: readonly string[] }): string[] {
  return [...paper.files, ...(paper.others ?? [])]
}

/**
 * What to say when a change adds a `\usepackage` to a file that is not where the preamble is: LaTeX loads a
 * package only before `\begin{document}`, so a section — any file the paper's first file pulls in, at any
 * depth — cannot. Said, not refused: the person decides. Null when the change adds none, or the file is the
 * paper's first (`main.tex`, or Root's frame on the tree).
 */
export function packageSaid(paper: { files: readonly string[] }, file: string, before: string, after: string): string | null {
  const count = (text: string) => (text.replace(/(^|[^\\])%.*$/gm, '$1').match(/\\(?:usepackage|RequirePackage)\b/g) ?? []).length
  const frame = paper.files[0]
  if (!frame || file === frame || count(after) <= count(before)) return null
  return `This adds a \\usepackage to ${file}, which is a section: LaTeX loads a package only in the preamble, so it belongs in ${frame}, where every section is typeset under it.`
}
