#!/usr/bin/env bun
import { run } from 'kehikot-module-protocol/run'

import { checksOn, stopChecks } from './compile/check.ts'
import { toolchainStream } from './compile/install.ts'
import { answer, BUILD, MANIFEST, MAX_BODY_BYTES, TICKET } from './doors.ts'
import { ID, PREFERRED_PORT } from './manifest.ts'
import { SAYS } from './says.ts'
import { stopDigester } from './tell.ts'
import { watchDoor } from './watch.ts'

/**
 * This module over its BUILT page (`bun run build`), on the same doors and the
 * same port. `run.sh` starts this when `dist/` carries a stamp of the commit
 * checked out, and Vite otherwise.
 *
 * Nothing this module says is decided here: the doors are `answer` in
 * `doors.ts`, mounted by the protocol's `run` exactly as `doors()` mounts them
 * on Vite. A build that is not this checkout's is never served: `run` answers
 * the page with a 503 saying which commit each is, and the command to run.
 */
console.log(SAYS)

/* Suggestions are compiled in the background before they are accepted (`compile/check.ts`), by a server and by nothing that only imports it. */
checksOn()

await run({
  id: ID,
  prefer: PREFERRED_PORT,
  dir: import.meta.dirname,
  manifest: MANIFEST,
  answer,
  build: BUILD,
  ticket: TICKET,
  maxBodyBytes: MAX_BODY_BYTES,
  /* `/api/toolchain/events`, how an install is going (`compile/install.ts`); the same door Vite mounts. */
  stream: toolchainStream,
  /* `/api/watch`, the stream that tells the page a paper moved (`watch.ts`); the same door Vite mounts. */
  before: watchDoor,
  /* A digest still waiting for its quiet while is dropped; `list_proposals` keeps every decision. */
  onStop: () => {
    stopDigester()
    stopChecks()
  },
})
