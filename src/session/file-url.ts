/**
 * 8.0: `file:` URLs for a given system, whatever system runs this code. Node's `fileURLToPath` and `pathToFileURL`
 * follow the machine they run on, so the Linux readers (a GNOME wallpaper, a `text/uri-list` clipboard) and
 * `open_application`'s file URLs misread each other's paths when the tests run on Windows (CI, 2026-12-09).
 */

/** The path a `file:` URL names on `platform`, or undefined when it names none (another host, no drive, an encoded slash). */
export function fileUrlToPath(text: string, platform: NodeJS.Platform = process.platform): string | undefined {
  let url: URL
  try { url = new URL(text) } catch { return undefined }
  if (url.protocol !== 'file:' || /%2f/i.test(url.pathname)) return undefined
  let pathname: string
  try { pathname = decodeURIComponent(url.pathname) } catch { return undefined }
  if (pathname.includes('\0')) return undefined
  const host = url.hostname && url.hostname !== 'localhost' ? url.hostname : ''
  if (platform === 'win32') {
    if (/%5c/i.test(url.pathname)) return undefined
    if (host) return `\\\\${host}${pathname.replace(/\//g, '\\')}`
    const drive = /^\/([A-Za-z]:)(\/.*)?$/.exec(pathname)
    return drive ? `${drive[1]}${(drive[2] ?? '/').replace(/\//g, '\\')}` : undefined
  }
  return host ? undefined : pathname
}

/** A POSIX path as a `file:` URL (what `pathToFileURL` gives on Linux and macOS). */
export function posixPathToFileUrl(path: string): string {
  return `file://${encodeURI(path).replace(/#/g, '%23').replace(/\?/g, '%3F')}`
}
