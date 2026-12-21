import { createHash } from 'node:crypto'
import { closeSync, createReadStream, openSync, readFileSync, rmSync, statSync, writeSync } from 'node:fs'
import { createGunzip } from 'node:zlib'

import { mayFetch, megabytes, safeEntry, tarHeader, unzipEntry, type Artefact } from './toolchain.ts'

/** No bytes for this long is a connection that has gone, not a slow one. */
const STALL_MS = 45_000
const MAX_REDIRECTS = 5

export class Cancelled extends Error {}

function resumeOffset(part: string, artefact: Artefact): number {
  let have = 0
  try {
    have = statSync(part).size
  } catch {
    /* Nothing from an earlier attempt. */
  }
  if (have > artefact.bytes) {
    rmSync(part, { force: true })
    have = 0
  }
  return have
}

/**
 * One artefact, to a `.part` file, picking up where an earlier attempt stopped.
 *
 * `redirect: 'manual'` is the point of the loop: every address is checked
 * against the row before it is asked, the redirect's included, instead of the
 * runtime following wherever it is sent.
 */
export async function download(
  artefact: Artefact,
  part: string,
  fetcher: typeof fetch,
  signal: AbortSignal,
  progress: (bytes: number) => void,
): Promise<void> {
  let have = resumeOffset(part, artefact)
  progress(have)
  if (have === artefact.bytes) return

  const host = new URL(artefact.url).hostname
  const stall = new AbortController()
  const stop = () => stall.abort()
  signal.addEventListener('abort', stop)
  let timer: ReturnType<typeof setTimeout> | undefined
  const alive = () => {
    clearTimeout(timer)
    timer = setTimeout(stop, STALL_MS)
  }
  let fd: number | null = null
  try {
    let address = artefact.url
    let response: Response | null = null
    for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
      if (!mayFetch(artefact, address)) throw new Error(`${host} answered with a redirect to somewhere this module does not download from. Nothing was fetched.`)
      alive()
      const answer = await fetcher(address, {
        redirect: 'manual',
        signal: stall.signal,
        headers: { accept: 'application/octet-stream', ...(have > 0 ? { range: `bytes=${have}-` } : {}) },
      })
      if (answer.status >= 300 && answer.status < 400) {
        const to = answer.headers.get('location')
        if (!to) throw new Error(`${host} answered with a redirect to nowhere.`)
        address = new URL(to, address).toString()
        await answer.body?.cancel().catch(() => undefined)
        continue
      }
      response = answer
      break
    }
    if (!response) throw new Error(`${host} redirected too many times.`)
    if (response.status === 416) {
      /* The server has no bytes past what is here, and what is here is not
         the whole file: the `.part` is of something else. Start again. */
      rmSync(part, { force: true })
      throw new Error(`The download of ${artefact.piece} could not be resumed. Try again and it starts from the beginning.`)
    }
    if (response.status !== 200 && response.status !== 206) throw new Error(`${host} answered ${response.status} for ${artefact.piece} ${artefact.version}.`)
    if (!response.body) throw new Error(`${host} answered with nothing.`)
    /* 206 is "the rest"; 200 is "all of it", whatever was asked. */
    if (response.status === 200) have = 0
    fd = openSync(part, have > 0 ? 'a' : 'w', 0o600)
    const reader = response.body.getReader()
    for (;;) {
      alive()
      const { done, value } = await reader.read()
      if (done) break
      if (have + value.length > artefact.bytes) throw new Error(`${host} sent more than ${artefact.piece} ${artefact.version} is. Nothing was installed.`)
      writeSync(fd, value)
      have += value.length
      progress(have)
    }
    if (have < artefact.bytes) throw new Error(`The download of ${artefact.piece} stopped early (${megabytes(have)} of ${megabytes(artefact.bytes)} MB). Try again and it carries on from there.`)
  } catch (caught) {
    if (signal.aborted) throw new Cancelled()
    if (stall.signal.aborted) throw new Error(`The download of ${artefact.piece} from ${host} stopped arriving. Check the connection and try again; it carries on from where it stopped.`)
    const said = (caught as Error).message ?? ''
    /* What `fetch` throws when there is no route to the host is a sentence
       about sockets. This is the one a person can act on. */
    if (caught instanceof TypeError || /fetch failed|unable to connect|ENOTFOUND|ECONNREFUSED|ECONNRESET|network|getaddrinfo|socket/i.test(said)) {
      throw new Error(`${host} could not be reached, so nothing was downloaded. Check that this machine is online and try again.`)
    }
    throw caught
  } finally {
    clearTimeout(timer)
    signal.removeEventListener('abort', stop)
    if (fd !== null) closeSync(fd)
  }
}

export function sha256Of(path: string): Promise<{ bytes: number; sha256: string }> {
  return new Promise((done, failed) => {
    const hash = createHash('sha256')
    let bytes = 0
    createReadStream(path)
      .on('data', (chunk) => {
        bytes += chunk.length
        hash.update(chunk)
      })
      .on('error', failed)
      .on('end', () => done({ bytes, sha256: hash.digest('hex') }))
  })
}

/** The one entry an artefact names, out of its (already verified) archive, into `to`. */
export async function extract(artefact: Pick<Artefact, 'format' | 'entry' | 'unpacked'>, archive: string, to: string): Promise<void> {
  if (artefact.format === 'zip') {
    const bytes = unzipEntry(readFileSync(archive), artefact.entry, artefact.unpacked)
    const fd = openSync(to, 'w', 0o600)
    try {
      writeSync(fd, bytes)
    } finally {
      closeSync(fd)
    }
    return
  }
  await untarEntry(archive, artefact.entry, artefact.unpacked, to)
}

/**
 * One regular file out of a `.tar.gz`, streamed.
 *
 * Every header is read and every name checked; only the bytes of the entry
 * wanted are written, and to `to`. A link by that name is refused — a link is
 * a path, and the point is that no path comes out of an archive.
 */
async function untarEntry(archive: string, entry: string, max: number, to: string): Promise<void> {
  let pending: Buffer = Buffer.alloc(0)
  let skip = 0
  let left = 0
  let fd: number | null = null
  let found = false
  let ended = false
  const stream = createReadStream(archive).pipe(createGunzip())
  try {
    for await (const chunk of stream as AsyncIterable<Buffer>) {
      if (ended) continue
      pending = pending.length ? Buffer.concat([pending, chunk]) : chunk
      for (;;) {
        if (left > 0) {
          const take = Math.min(left, pending.length)
          if (!take) break
          writeSync(fd!, pending.subarray(0, take))
          pending = pending.subarray(take)
          left -= take
          if (left === 0) {
            closeSync(fd!)
            fd = null
          }
          continue
        }
        if (skip > 0) {
          const take = Math.min(skip, pending.length)
          if (!take) break
          pending = pending.subarray(take)
          skip -= take
          continue
        }
        if (pending.length < 512) break
        const header = tarHeader(pending.subarray(0, 512))
        pending = pending.subarray(512)
        if (!header) {
          ended = true
          break
        }
        const padded = Math.ceil(header.size / 512) * 512
        /* 'x', 'g' and 'L' carry a name for the entry after them, not a file.
           Their data is passed over; nothing is ever written under a name
           they give. */
        const meta = header.type === 'x' || header.type === 'g' || header.type === 'L' || header.type === 'K'
        if (!meta && !safeEntry(header.name.replace(/^\.\//, '').replace(/\/+$/, '') || '.')) {
          throw new Error(`the archive holds a file named ${JSON.stringify(header.name)}, which no honest archive does`)
        }
        if (!meta && header.name.replace(/^\.\//, '') === entry) {
          if (found) throw new Error(`the archive holds ${entry} twice`)
          if (header.type !== '0') throw new Error(`${entry} in the archive is not a file`)
          if (header.size > max || header.size === 0) throw new Error(`${entry} in the archive is not the size it should be`)
          found = true
          fd = openSync(to, 'w', 0o600)
          left = header.size
          skip = padded - header.size
        } else {
          skip = padded
        }
      }
    }
  } finally {
    if (fd !== null) closeSync(fd)
    stream.destroy()
  }
  if (left > 0) throw new Error('the archive is cut short')
  if (!found) throw new Error(`the archive does not hold ${entry}`)
}
