import { DOCUMENT_PROPOSALS, MANIFEST_KIND, MODULE_FOLDERS, PROTOCOL, SERVICE_SPACE, TREE_MODULES, manifestSchema, moduleFolder, type Manifest } from 'kehikot-module-protocol'
import pkg from './package.json'
/* This module's introduction (protocol 2.57.0): slides the host shows in its introduction dialog. Also
   read as a file from the repository, so a person can watch it before the module runs or is installed. */
import intro from './intro.json'

/** "How to use" (protocol 2.52.0). Each string one line of plain text. */
export const HELP = {
  summary: 'The paper the open epic is aimed at: its LaTeX source in an editor, and the PDF it compiles to beside it, with every change to it waiting for your review.',
  sections: [
    {
      title: 'What it shows',
      points: [
        'The paper for the epic the kehikko is on, and nothing else: the source on one side, the compiled PDF on the other, or one of them where there is room for one.',
        'The line over the editor names the file, whether it is saved, and the section and page you are on.',
        'A compile that fails shows the error with its file and line, and the last PDF that compiled stays on screen.',
        'Changes waiting for review, marked in the source where they sit with their reason and the count. With parts picked in the bar, only those parts’ chapters.',
      ],
    },
    {
      title: 'How to use it',
      points: [
        'Type in the source. A pause, or Command-S, saves the file and the PDF follows.',
        'Select some source and choose PDF, or Show this line in the PDF, to see where it came out; press the PDF to go to the line it came from.',
        'Each change is shown where it stands: what leaves struck through, what comes underlined after it. Accept change or Decline (Cancel change) answers it; Edit opens a suggestion’s new text in a box. Enter and Esc answer the one in front; Next and Previous go across files.',
        'Beside an agent’s suggestion it says whether the paper compiles with it, tried in a scratch copy and never in your folder. Where it would not, Accept needs a second press; if the paper stops compiling after one, Cancel the last accepted change is offered.',
        'A change in several places has its buttons at each of them and is answered as one; the arrows on it, and Next and Previous, step through the places. Edit the new words and Accept my version stands beside Accept as suggested; Esc or a click elsewhere leaves editing and keeps what you typed.',
        'Decline asks why on the suggestion’s tag: write a line and press Enter, or press Enter again to decline without one. It leaves at once, with Undo for a few seconds; then the agent is told what and why. Changes › Declined keeps the history.',
        'View holds Source, Changes (every change waiting, in one list) or PDF, the chapter to open, Auto accept changes, Jump to next change, Show changes as suggested (to read without what leaves), and the compile log. Go lists every file and its sections. Run holds Compile and Commit.',
        'With no paper yet, start one from a template (Article, IEEE conference, Report or thesis) or copy a folder on this computer.',
        'Commit commits what you accepted, with the reasons, and leaves out what still waits for review. It never pushes.',
      ],
    },
    {
      title: 'What agents can do',
      points: [
        'Read the paper: list_papers, list_sections, read_paper and read_source.',
        'Suggest a change with propose_edit, saying why; revise or withdraw it with revise_edit and withdraw_edit, and give the reason for a change made in the files with explain_change.',
        'Read what became of a suggestion with list_proposals, including the reason you gave for declining it and, once it is known, whether the paper compiles with one that is waiting; the agent that suggested it is also told when its session can be reached.',
        'Press Compile. An agent cannot accept or cancel a change, turn on Auto accept, or commit.',
      ],
    },
    {
      title: 'Rules',
      points: [
        'A paper is a folder with a main.tex in it, under the project’s .kehikot/paper folder, named for its epic.',
        'Any change to a file Paper shows is a change to review, whoever made it. Nothing an agent suggests is in the file until you accept it, and what you accept is the words you were shown: if they changed meanwhile, you are shown the new ones first.',
        'Auto accept takes what arrives without showing it, except a suggestion that would stop the paper compiling: that waits for you.',
        'If the file changed on disk while you typed, nothing is written over it: you choose Take the disk’s or Keep mine.',
        'Compiling needs a LaTeX engine; without one the PDF side offers to install one.',
      ],
    },
  ],
}

export const ID = 'kehikot.paper'
/** The module's version: package.json's, the one place it is written. A release is tagged with it. */
export const VERSION: string = pkg.version

/**
 * The port this app would rather have, said once and beside the name it belongs
 * to.
 *
 * It used to be said twice — `--port "${PORT:-7870}"` on the last line of
 * `run.sh` and `Number(process.env.PORT ?? 7870)` in `register.ts` — with
 * nothing holding the two together, and a third copy of the number sitting in
 * `~/Library/Application Support/Kehikot/modules` from whenever somebody last ran the second. This is the
 * same shape as the roots `run.sh` argues about further down: a value that lives
 * in two places is a value one edit away from being wrong in one of them, and
 * the failure is quiet either way.
 *
 * It is here rather than in `vite.config.ts` because `register.ts` needs it too,
 * and importing a Vite config to read one number would build the whole plugin
 * list — and, in this module, walk the papers root — on the way to finding out
 * what to write down.
 *
 * It is a PREFERENCE and not a promise. 7820 through 7960 belong to the other
 * modules on this machine, and if something else holds 7870 when this starts
 * then `serves()` moves to the next free port and rewrites the registration to
 * match — see `kehikot-module-protocol/serve`. A host reads the registry, so the
 * registry is the thing that has to be true; this number is only where to start
 * looking.
 */
export const PREFERRED_PORT = 7870

/**
 * What this app says about itself when a host asks.
 *
 * The manifest is the smallest half of this program and the only half a host
 * ever reads. Everything else here works with nothing on the other end — open
 * `http://127.0.0.1:7870/app?project=…&epic=…` in a browser and the whole
 * editor is there, the address saying what the canvas would. So read this as a
 * description of the
 * ENRICHMENT, and of an unusually thin one: all this file really asks for is a
 * tab. What arrives through it — which epic the canvas is on — is not something
 * a module has to ask for at all.
 *
 * ## Protocol 2, and the rename that made this file necessary to rewrite
 *
 * The module this was extracted from declared protocol 1, which meant a host
 * running 2 framed it as *incompatible* and never greeted it — a container that
 * loads a page and then refuses to talk to it, for a reason visible only in the
 * host's own log. The rename is not cosmetic and it reaches into three places
 * here: `epics.list` and `epic.get` are the method names now, `kehikot.context`
 * carries `epic` where it carried `slug`, and a mode's scope is `epic` where it
 * was `journey`. This app reads only the third and the middle one, but the
 * declaration has to be honest about all of it.
 *
 * ## What is declared, and the longer list of what is not
 *
 * - **The one thing this app needs is not declared, because it cannot be.**
 *   Which epic is open arrives unbidden on the greeting and on every
 *   `kehikot.context`, to every module, whatever it declared. So the paper on
 *   screen is drawn from this machine's own disk with nothing asked of anybody,
 *   and every state below is reachable with no host at all.
 * - **`uses` is empty, and `epics:read` was taken OUT of it.** It was declared
 *   for one drawing: a list of every paper on this machine, with a muted line
 *   under it naming the epics a host knew about that had no paper. That list is
 *   gone — a container shows the paper for the epic the canvas is on and nothing
 *   else — and with it the only reader of `epics.list`.
 *
 *   Removing the declaration rather than leaving it is the point. A capability
 *   asked for and never used is a request a person has to grant, evaluate and
 *   re-evaluate for a program that will not call the method; it makes this
 *   module look like it wants a list of the epics, which is now false. The
 *   protocol's rule is that a declaration is not a request and is not answered,
 *   so nothing breaks either way — which is exactly why an unused one would
 *   never be noticed, and exactly why it goes now rather than later.
 * - **`passage:set` — declared, and it is the capability that matters to
 *   anybody else.** A reader drags across a paragraph, and this app can do something no
 *   other program on the canvas can: turn "these words on screen" into
 *   `chapters/2_bridge.tex`, bytes 4120–4380, and the text that was there. That
 *   is a fact about where the reader is standing, and the protocol's answer for
 *   such a fact is the context — the host holds it and every container is told,
 *   which is how a notes container beside this one narrows to the paragraph without
 *   either module having been written for the other.
 *
 *   It is worth being plain about what this asks for, because it is more than
 *   `selection:set` asks for. A selection broadcasts refs. This broadcasts a
 *   path on the operator's disk, a place inside it, and a paragraph of the
 *   document — to every framed module on the canvas, including ones this app
 *   has never heard of. Somebody deciding whether to place this module is
 *   entitled to read that in a sentence rather than infer it, which is why the
 *   protocol's own text for the capability spells it out and why this note
 *   exists rather than a line saying "sets the passage".
 *
 *   Declared where `epics:read` was removed, and by the same rule: a capability
 *   is declared when the program calls the method and not otherwise.
 * - **`showing:set` — declared, beside `passage:set` and for what it cannot
 *   say.** A passage is one place: the file the caret is in. This page shows
 *   more than that — the whole paper, or under a focus the files of every
 *   ticked part — and a neighbour that narrows to "what the paper is showing"
 *   was narrowing to one chapter of two, or to `main.tex`, which nothing
 *   cites. So the files on screen are said too (`filesShown` in
 *   `src/focus.ts`): paths on the operator's disk, with no page, range or
 *   quote, to every framed module. It moves nobody, and it is said when the
 *   ticks or the paper's file list change — never on a keystroke.
 * - **`state:keep` — declared, for one line of view state.** Which file of
 *   which paper was open and which tab was in front, so that a paper opens
 *   where its reader left it after the window itself has gone. Not the
 *   auto-approve tick, which is a permission and stays in this browser;
 *   `src/remembered.ts` argues both. A host that keeps nothing costs a reader
 *   nothing they had before.
 * - **`parts:set` — declared, for one press.** The list of an epic's parts is
 *   the host's and this module never writes it. But a paper already knows
 *   what its chapters are, and an epic with a paper and no parts is one press
 *   from having a part to each: "a part for each chapter" asks the host to add
 *   them (`parts.set`, `src/use-chapters.ts`). Asked on a person's press and
 *   never otherwise — and once per paper about an id no part has, which
 *   changes nothing, to learn whether this host keeps parts at all before
 *   either control is drawn.
 * - **`content:report` — declared, beside it.** Which chapter is which part's
 *   is this module's to keep (`chapters.ts`), and what it holds for a part is
 *   published where every module's is. When that changes the canvas is told
 *   (`content.changed`), which is the host's cue to read it again: a notes
 *   container beside this one then narrows by a chapter set here.
 * - **`steps:read` — not declared.** A paper is prose. It argues for an
 *   arrangement; it does not track work, and a reader that drew a step rail
 *   beside the argument would be a second, worse step tracker.
 * - **`live:read` — not declared.** The papers here write `\gh{41}` and `!1801`
 *   inline, and the temptation to colour those with what a tracker last said is
 *   real. It is refused on purpose: a paper is a document that has to read the
 *   same in the browser and in the compiled PDF, and a reference that is grey
 *   in one and green in the other is two documents. A module that tracks the work is where a
 *   reference gets a state; here it is a citation.
 * - **`stage:report` — not declared.** Nothing here does work, so nothing here
 *   has a stage to report.
 * - **`view:navigate` — not declared.** This app is a panel a reader is already
 *   standing in. It wants to be walked TO, which is `kehikot.goto` arriving and
 *   needs no declaration; the day the section list should move the HOST's open
 *   epic rather than only this page's scroll, this is the line that changes.
 * - **Tracker access — not declared, and there is no capability for it.** This
 *   app speaks to no network at all. It reads files.
 * - **`prompt: false`, and the reason rather than the fact.** A prompt is
 *   standing instructions somebody writes FOR a module, and it earns its place
 *   when the module has a decision it would make differently having read them.
 *   This one has none: it parses a `.tex` file and draws it. There is no
 *   generation to steer, no filter to bias, no tone to set. Declaring it true
 *   would put a prompt dialog in the host's chrome that fed a string into a
 *   program with nowhere to put it — and the host owns that dialog, so this app
 *   must not grow one of its own either.
 * - **No extensions.** Nothing here happens that another module would want to
 *   be told about, and `consumes` is unimplemented everywhere, so declaring it
 *   would be declaring an intention this app could not act on.
 *
 * And per the protocol's own README: a declaration is not a request and is not
 * answered. The host refuses whatever it likes at every call whatever is
 * written here, so the page is built to be refused — the epic list arriving
 * adds a line and its absence removes one, and neither is a state a reader has
 * to wait in.
 *
 * ## The write needs no capability, and that is worth writing down
 *
 * The page edits the paper's `.tex` and saves it, and runs a LaTeX engine on
 * this machine to compile it. It is fair to look here for the declaration that
 * permits either. There is none, and there is no
 * field it would go in.
 *
 * `CAPABILITIES` in the protocol is a list of things a module asks a HOST to do
 * for it: read the epics, report a stage, move the canvas, set the passage
 * every other container is told about. This write is none of those. It goes to
 * this module's own `/api`, on this module's own origin, into a file in the
 * project the host already said was open — the host is not asked, is not
 * involved, and would have nothing to answer. Inventing a `paper:write` here
 * would declare a permission over a method nobody implements, which is the
 * failure the `epics:read` paragraph above is about and worse: a request a
 * person has to grant, for a program that will never call it, standing in front
 * of a write that happens anyway.
 *
 * What the write DOES depend on in this file is `storage: true`, one section
 * down, and that dependency is real rather than incidental — read the two
 * together.
 *
 * `guidance` changed with it. It used to end by telling every agent on the
 * canvas that this module only reads, and an agent acting on a sentence that
 * has stopped being true is the thing a manifest exists to prevent.
 *
 * ## Storage, and why THIS module asks for it
 *
 * The argument is a sibling module's, unchanged, and it used to be worth restating
 * because the conclusion looked wrong from the outside: this module is
 * read-only, so surely it needs no origin? It is not read-only any more, which
 * removes the paradox and raises the stakes — see the end of this section.
 *
 * It needs one because it SERVES ITS OWN `/api`. Without `storage: true` a host
 * frames the page without `allow-same-origin`, the page runs on an opaque
 * origin, and an opaque origin matches nothing — so the page's fetches of its
 * own `/api/paper` are cross-origin, and `<script type="module">` is always
 * fetched in CORS mode besides. The server would then have to answer every
 * request with a permissive `Access-Control-Allow-Origin`, or not one line of
 * this page would run. That header is the hazard: it is an invitation to every
 * page in every tab to read this origin.
 *
 * The module this was extracted from went further and had `app.use(cors())`
 * with no options at all, in front of a `POST /api/edits` that wrote to the
 * author's thesis. Half of that combination is now here: there IS a write path,
 * because a reader can correct a sentence in place. The other half is not, and
 * this declaration is what keeps it out — there is no `server.cors` line in
 * `vite.config.ts`, so the page keeps a real origin and the ticket printed into
 * it stays unreadable from any other page. `storage: true` was a convenience
 * for the reads and it is load-bearing for the writes. See the essay at the
 * head of `doors.ts`.
 *
 * What the sandbox gives up is small and worth naming. The origin this page
 * regains is `127.0.0.1:7870`; a host is on `127.0.0.1:4181`. Different ports
 * are different origins, so the page still cannot reach into the host. It can
 * reach itself, which is all it asked for.
 */
export const MANIFEST: Manifest = manifestSchema.parse({
  kind: MANIFEST_KIND,
  /**
   * Parsed rather than shipped as a bare object.
   *
   * The protocol package is explicit that its schemas are a convenience and
   * never the host's check — the host runs its own copy over what arrives on
   * the wire. That cuts both ways: running it HERE is the cheapest way for this
   * app to learn it has written a manifest no host will accept, and to learn it
   * when this file is imported rather than from a host's refusal in somebody
   * else's log.
   */
  protocol: PROTOCOL,
  id: ID,
  name: 'Paper',
  /* The icon a host draws beside the name: a key of the protocol's module icons, never a path
     or URL. The mark of the tool this module fronts, which identifies that tool and nothing
     else; the same key Kehikot's official list gives it. */
  icon: 'lucide:file-text',
  version: VERSION,
  /* 2: on the tree of spaces a project's papers are moved into its one paper (`move.ts`), so an older
     release, which reads each epic's own folder, is refused on a project this one has moved. */
  dataVersion: 2,
  /* Where a host files this module in its list, most fitting first. */
  tags: ['writing', 'reading'],
  summary: 'The paper this epic is aimed at: its LaTeX source in an editor, and the PDF it compiles to beside it.',
  /**
   * What an agent should do about this module being here.
   *
   * Not what it shows — the summary says that, and a host that framed it can
   * see it. This says what its PRESENCE OBLIGES, and a host composes it into
   * the prompt every agent on the canvas is handed, attributed to this module.
   */
  guidance:
    'This epic is aimed at a paper, and the paper is the argument the work is supposed to make ' +
    'true. Read the relevant sections before changing behaviour: if a sentence in it describes ' +
    'what the code does, your change can make that sentence false, and the paper is then part of ' +
    'the work rather than documentation of it. Cite by section when you say a change follows from ' +
    'the paper, so a reader can check you. To change the paper while somebody has it open, use ' +
    'propose_edit on this module\'s MCP door: it shows the change in the .tex where it sits and the person ' +
    'decides — nothing you can call there writes to a .tex (revise_edit and withdraw_edit change only your own pending suggestion), and it takes LaTeX markup as well as prose. ' +
    'Accepting one commits it to the paper\'s own repository. For a new file or a restructuring, edit the ' +
    '.tex on disk with the tools you already have. Never restate here what the paper already says, ' +
    'because two copies of an argument drift.',
  /* "How to use" (protocol 2.52.0), and the introduction (protocol 2.57.0). */
  help: HELP,
  intro,
  entry: '/app',
  /* What its content belongs to (protocol 2.29.0): one mode per scope, the default first. */
  modes: [
    { id: 'paper', label: 'Paper', scope: 'epic', scopeSays: 'the open epic’s paper' },
    { id: 'project', label: 'Whole paper', scope: 'project', scopeSays: 'the whole project’s paper' },
  ],
  mcp: {
    url: '/mcp',
    transport: 'http',
    /* "In a project" and not "on this machine", because that is the shape of
       the door now: every tool takes a project and none of them can be asked
       about the disk. An `about` still promising a machine-wide list would have
       an agent call `list_papers` with no project and read the refusal as a
       fault in the module. */
    about: 'The papers in a project: which epics have one, their sections, the prose or the raw source of any section, and suggesting a change to one.',
  },
  extensions: { emits: [], consumes: [] },
  /**
   * What this page MOVES for, in the protocol's own words for it.
   *
   * `parts`, because a person pointing the canvas at some of the epic's parts
   * moves this page: only the files a picked part has are listed, only the
   * pages those files printed are drawn, and nothing is said about the pick
   * but one sentence in a pane it left empty. The rule is the protocol's
   * (`useFocus().narrow`); `src/focus.ts` has what a file's anchor is. With
   * nothing picked the page is exactly what it was. It sets nothing: the
   * picking is the host's own control.
   *
   * `passage`, because it always has: a passage another module points at is
   * opened, scrolled to and marked here (`src/pointed.ts`). It was not
   * declared, since this manifest had no `reacts` at all, which left it
   * saying less than the program did; the word is added with the list.
   */
  reacts: ['passage', 'parts'],
  declares: {
    protocol: `>=${PROTOCOL} <${PROTOCOL + 1}`,
    /* Five entries, and see the essay above. What this app READS is handed to it
       unbidden, on the greeting and on every context, whatever it declared —
       which epic is open, and now also `passage`, so a container that holds a note
       about a passage can turn this one to it. There has never been anything to
       ask for on that side, and there should not be: a context is broadcast to
       every framed module, and a permission over what a host is already sending
       would be a permission over nothing.

       What it WRITES is `passage.set`, and that IS a capability because it
       changes what every other container on the canvas is told. Doing both is the
       shape that can loop, so the rule about when this module speaks is in
       `shouldPublish` with a test rather than in a comment: never while it is
       showing a passage somebody else set, and never back at the container that set
       it.

       `state.set` changes nothing anybody else is told: the host keeps a
       string it does not read and hands it back to this module alone.

       `parts.set` and `content.changed` are for the chapters: a part to each
       chapter, on a press, and saying that what this module holds for the
       parts has changed.

       `address:open` (2.10.0) is a link in the PDF — an `\href`, a `\url` —
       pressed by the reader: the address is handed to the canvas, for the module
       there that shows pages, under the host's rules. Only on a press, never by
       itself; without a host, or when the host declines, it opens in a new tab.

       `agents:message` is `messages.notify` alone, from the server: a decline is
       said to the agent session that filed it at once (once the seconds for
       Undo are over), with the passage and the reason, a reason given later
       following once; what was accepted is said once the person has answered
       every suggestion it filed on a file (`tell.ts`, the protocol's follow-up digest).

       `spaces:read` is `spaces.tree`, from the server: on the tree of spaces the project has one paper,
       each space's section in its own folder, read in the tree's order (`tree.ts`). */
    uses: ['passage:set', 'showing:set', 'state:keep', 'parts:set', 'content:report', 'activity:report', 'address:open', 'agents:message', 'spaces:read'],
    /* What this module publishes for the others (protocol 2.21.0): documents for the parts of an
       epic, the chapter files each part has, in its `parts.json` (`chapters.ts`). A skill that needs
       "a module that keeps documents for an epic's parts" — a flow-design skill, say — finds it by this
       word, not by this module's id. */
    provides: ['documents'],
    storage: true,
    prompt: false,
  },
  /* The service other modules use this one through (protocol 2.83.0), so none of them names it: an
     epic's paper as a document that takes edits only as proposals. Its folder, its main file and the
     tools on this module's door are said here and nowhere else; `test/services.test.ts` holds them to
     the tools the door has. */
  services: {
    [DOCUMENT_PROPOSALS]: {
      name: 'Paper',
      /* ONE descriptor, at Root: on the tree of spaces the project has one paper, whose files are named from
         `.kehikot/` (Root's folder, `{space}` filled with `[]`), its frame first. A reader narrows it to a
         space by the files' folders (`spaceOfKehikotPath`), never by a folder per epic. */
      root: SERVICE_SPACE,
      main: `${TREE_MODULES}/${moduleFolder(ID)}/frame.tex`,
      tools: { sections: 'list_sections', source: 'read_source', propose: 'propose_edit', proposals: 'list_proposals' },
    },
    /* The folder under `.kehikot/` this module is the only writer of (protocol 2.85.0), so a module
       that shows the project's files can say whose a file is without naming this one. */
    [MODULE_FOLDERS]: {
      name: 'Paper',
      folders: [{ folder: moduleFolder(ID), says: 'The paper: its LaTeX sources, chapters and figures (each space\'s section in that space\'s folder; before the tree, each epic\'s paper).', derived: false }],
    },
  },
  health: '/healthz',
})
