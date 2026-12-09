import { homedir } from 'node:os'
import { join } from 'node:path'

/**
 * Where this module keeps what it can make again: every paper's build folder and the engines' own caches.
 * Spelled here once, and nowhere else.
 *
 * The operating system's cache directory for the user, as each system names it (Apple's File System
 * Programming Guide for `~/Library/Caches`; the XDG Base Directory Specification for `$XDG_CACHE_HOME`;
 * `%LOCALAPPDATA%` on Windows). Not the temporary directory any more: macOS empties `$TMPDIR` of what has
 * not been used for a few days, so a paper opened after a weekend compiled from nothing, and one cache folder
 * is one path for a work machine's IT to leave out of an antivirus scan. Nothing here is a project's data:
 * every byte is made again by a compile, and a system that clears its caches costs one compile.
 *
 * `KEHIKOT_PAPER_BUILD_DIR` puts it elsewhere (the tests point it at a scratch folder).
 */
export function cacheRoot(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  home: string = homedir(),
): string {
  if (env.KEHIKOT_PAPER_BUILD_DIR) return env.KEHIKOT_PAPER_BUILD_DIR
  if (platform === 'darwin') return join(home, 'Library', 'Caches', 'Kehikot', 'paper')
  if (platform === 'win32') return join(env.LOCALAPPDATA || join(home, 'AppData', 'Local'), 'Kehikot', 'Cache', 'paper')
  return join(env.XDG_CACHE_HOME || join(home, '.cache'), 'kehikot', 'paper')
}
