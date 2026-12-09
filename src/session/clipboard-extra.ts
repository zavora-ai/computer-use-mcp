/**
 * 8.0 (docs/specs/v8/desktop-extras.md, X2): the clipboard beyond text. `read_clipboard` returns copied files as their
 * paths and a copied image as a PNG file (and the image itself when it is small enough); `write_clipboard` takes
 * `image` (a file) or `files` (paths, pasted as files in a file manager or a mail).
 *
 * - macOS: NSPasteboard from JavaScript for Automation (file URLs, PNG or TIFF data, NSImage).
 * - Windows: System.Windows.Forms.Clipboard from Windows PowerShell in a single-threaded apartment.
 * - Linux: wl-clipboard on Wayland, xclip on X11 (`text/uri-list` for files, `image/png` for images).
 */
import { fileURLToPath, pathToFileURL } from 'node:url'
import type { SpawnBounded } from './spawn.js'
import { windowsPowerShellArgs } from './admin-handlers.js'

export interface ClipboardContents {
  text: string | null
  files: string[]
  image: { path: string; width: number | null; height: number | null; bytes: number } | null
}

/** A PNG's width and height from its IHDR chunk. */
export function pngSize(data: Uint8Array): { width: number; height: number } | null {
  if (data.length < 24 || data[0] !== 0x89 || data[1] !== 0x50 || data[2] !== 0x4e || data[3] !== 0x47) return null
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
  return { width: view.getUint32(16), height: view.getUint32(20) }
}

/** `text/uri-list` into paths (file URLs only; comments and other schemes are left out). */
export function pathsFromUriList(text: string): string[] {
  const out: string[] = []
  for (const line of text.split(/\r?\n/)) {
    const uri = line.trim()
    if (!uri.startsWith('file://')) continue
    try { out.push(fileURLToPath(uri)) } catch { /* not a local file */ }
  }
  return out
}

const MAC_READ = String.raw`ObjC.import('AppKit')
function run(argv) {
  const pb = $.NSPasteboard.generalPasteboard
  const out = { files: [], text: null, image: null }
  const urls = pb.readObjectsForClassesOptions($([$.NSURL]), $({ NSPasteboardURLReadingFileURLsOnlyKey: true }))
  if (urls && !urls.isNil()) for (let i = 0; i < Number(urls.count); i++) out.files.push(ObjC.unwrap(urls.objectAtIndex(i).path))
  const text = pb.stringForType('public.utf8-plain-text')
  if (text && !text.isNil()) out.text = ObjC.unwrap(text)
  if (!out.files.length) {
    let data = pb.dataForType('public.png')
    if (!data || data.isNil()) {
      const tiff = pb.dataForType('public.tiff')
      if (tiff && !tiff.isNil()) { const rep = $.NSBitmapImageRep.imageRepWithData(tiff); if (rep && !rep.isNil()) data = rep.representationUsingTypeProperties(4, $({})) }
    }
    if (data && !data.isNil() && data.writeToFileAtomically(argv[0], true)) out.image = { path: argv[0], bytes: Number(data.length) }
  }
  return JSON.stringify(out)
}`

const MAC_WRITE = String.raw`ObjC.import('AppKit')
function run(argv) {
  const kind = argv[0], paths = argv.slice(1)
  const pb = $.NSPasteboard.generalPasteboard
  if (kind === 'image') {
    // The file's own bytes when it is a PNG (exact), a PNG made from it otherwise, and TIFF for apps that read only
    // that. Writing the NSImage alone puts nothing there when ImageIO cannot encode it as TIFF (a 2 x 1 PNG, seen
    // live), while writeObjects still says it worked; so check what the pasteboard holds.
    const data = $.NSData.dataWithContentsOfFile(paths[0])
    const image = data && !data.isNil() ? $.NSImage.alloc.initWithData(data) : null
    if (!image || image.isNil() || !image.isValid) return JSON.stringify({ ok: false, error: 'not_an_image' })
    const tiff = image.TIFFRepresentation
    let png = null
    if (/\.png$/i.test(paths[0])) png = data
    else if (tiff && !tiff.isNil()) { const rep = $.NSBitmapImageRep.imageRepWithData(tiff); if (rep && !rep.isNil()) png = rep.representationUsingTypeProperties(4, $({})) }
    pb.clearContents
    if (png && !png.isNil()) pb.setDataForType(png, 'public.png')
    if (tiff && !tiff.isNil()) pb.setDataForType(tiff, 'public.tiff')
    const held = ObjC.deepUnwrap(pb.types) || []
    return JSON.stringify(held.includes('public.png') || held.includes('public.tiff') ? { ok: true } : { ok: false, error: 'The image could not be put on the clipboard.' })
  }
  pb.clearContents
  return JSON.stringify({ ok: !!pb.writeObjects($(paths.map(p => $.NSURL.fileURLWithPath(p)))) })
}`

const quotePs = (value: string) => `'${value.replace(/'/g, "''")}'`

export function windowsReadScript(out: string): string {
  return `Add-Type -AssemblyName System.Windows.Forms, System.Drawing
$out = @{ files = @([Windows.Forms.Clipboard]::GetFileDropList()); text = $null; image = $null }
if ([Windows.Forms.Clipboard]::ContainsText()) { $out.text = [Windows.Forms.Clipboard]::GetText() }
if ($out.files.Count -eq 0 -and [Windows.Forms.Clipboard]::ContainsImage()) {
  $img = [Windows.Forms.Clipboard]::GetImage(); $img.Save(${quotePs(out)}, [Drawing.Imaging.ImageFormat]::Png)
  $out.image = @{ path = ${quotePs(out)}; bytes = (Get-Item -LiteralPath ${quotePs(out)}).Length }
}
$out | ConvertTo-Json -Compress -Depth 3`
}

export function windowsWriteScript(kind: 'image' | 'files', paths: string[]): string {
  if (kind === 'image') {
    return `Add-Type -AssemblyName System.Windows.Forms, System.Drawing
$img = [Drawing.Image]::FromFile(${quotePs(paths[0])}); [Windows.Forms.Clipboard]::SetImage($img); '{"ok":true}'`
  }
  return `Add-Type -AssemblyName System.Windows.Forms
$c = New-Object Collections.Specialized.StringCollection
${paths.map(path => `[void]$c.Add(${quotePs(path)})`).join('\n')}
[Windows.Forms.Clipboard]::SetFileDropList($c); '{"ok":true}'`
}

export interface ClipboardExtraContext {
  platform: NodeJS.Platform
  spawn: SpawnBounded
  signal?: AbortSignal
  env?: NodeJS.ProcessEnv
}

function linuxTool(env: NodeJS.ProcessEnv): 'wl' | 'xclip' {
  return env.WAYLAND_DISPLAY ? 'wl' : 'xclip'
}

/** Read what is on the clipboard; an image is written to `imagePath` as a PNG. */
export async function readClipboardExtra(context: ClipboardExtraContext, imagePath: string): Promise<ClipboardContents> {
  const { platform, spawn, signal } = context
  const env = context.env ?? process.env
  if (platform === 'darwin') {
    const result = await spawn('osascript', ['-l', 'JavaScript', '-e', MAC_READ, imagePath], 15_000, signal)
    if (result.code !== 0) throw new Error(result.stderr.trim().slice(0, 300) || `osascript exited ${result.code}`)
    return normalise(JSON.parse(result.stdout.trim() || '{}'))
  }
  if (platform === 'win32') {
    const result = await spawn('powershell.exe', ['-STA', ...windowsPowerShellArgs(windowsReadScript(imagePath))], 20_000, signal)
    if (result.code !== 0) throw new Error(result.stderr.trim().slice(0, 300) || `PowerShell exited ${result.code}`)
    return normalise(JSON.parse(result.stdout.trim() || '{}'))
  }
  const tool = linuxTool(env)
  const types = tool === 'wl' ? await spawn('wl-paste', ['--list-types'], 5_000, signal) : await spawn('xclip', ['-selection', 'clipboard', '-t', 'TARGETS', '-o'], 5_000, signal)
  if (types.code === -1 && /ENOENT/.test(types.stderr)) throw new Error(tool === 'wl' ? 'wl-paste is not here (install wl-clipboard).' : 'xclip is not here (install xclip).')
  const offered = types.stdout.split('\n').map(type => type.trim())
  const take = (type: string) => tool === 'wl' ? spawn('wl-paste', ['--no-newline', '--type', type], 5_000, signal) : spawn('xclip', ['-selection', 'clipboard', '-t', type, '-o'], 5_000, signal)
  const out: ClipboardContents = { text: null, files: [], image: null }
  if (offered.includes('text/uri-list')) out.files = pathsFromUriList((await take('text/uri-list')).stdout)
  if (offered.some(type => /^(text\/plain|UTF8_STRING|STRING)/.test(type))) {
    const text = await take(offered.includes('text/plain;charset=utf-8') ? 'text/plain;charset=utf-8' : offered.includes('UTF8_STRING') ? 'UTF8_STRING' : 'text/plain')
    if (text.code === 0) out.text = text.stdout
  }
  if (!out.files.length && offered.includes('image/png')) {
    const command = tool === 'wl' ? 'wl-paste --type image/png > "$1"' : 'xclip -selection clipboard -t image/png -o > "$1"'
    const saved = await spawn('sh', ['-c', command, 'sh', imagePath], 10_000, signal)
    if (saved.code === 0) out.image = { path: imagePath, width: null, height: null, bytes: 0 }
  }
  return out
}

function normalise(raw: { files?: unknown; text?: unknown; image?: { path?: string; bytes?: number } | null }): ClipboardContents {
  const files = Array.isArray(raw.files) ? raw.files.filter((file): file is string => typeof file === 'string') : typeof raw.files === 'string' ? [raw.files] : []
  return {
    text: typeof raw.text === 'string' ? raw.text : null,
    files,
    image: raw.image?.path ? { path: raw.image.path, width: null, height: null, bytes: Number(raw.image.bytes ?? 0) } : null,
  }
}

/** Put an image file or files on the clipboard. */
export async function writeClipboardExtra(context: ClipboardExtraContext, kind: 'image' | 'files', paths: string[]): Promise<{ ok: boolean; error?: string }> {
  const { platform, spawn, signal } = context
  const env = context.env ?? process.env
  if (platform === 'darwin') {
    const result = await spawn('osascript', ['-l', 'JavaScript', '-e', MAC_WRITE, kind, ...paths], 15_000, signal)
    if (result.code !== 0) return { ok: false, error: result.stderr.trim().slice(0, 300) || `osascript exited ${result.code}` }
    return JSON.parse(result.stdout.trim() || '{"ok":false}') as { ok: boolean; error?: string }
  }
  if (platform === 'win32') {
    const result = await spawn('powershell.exe', ['-STA', ...windowsPowerShellArgs(windowsWriteScript(kind, paths))], 20_000, signal)
    return result.code === 0 ? { ok: true } : { ok: false, error: result.stderr.trim().slice(0, 300) || `PowerShell exited ${result.code}` }
  }
  // wl-copy and xclip stay behind to serve the clipboard: their output goes nowhere, so nothing waits for them.
  const tool = linuxTool(env)
  const type = kind === 'image' ? (/\.jpe?g$/i.test(paths[0]) ? 'image/jpeg' : 'image/png') : 'text/uri-list'
  const command = kind === 'image'
    ? (tool === 'wl' ? `wl-copy --type ${type} < "$1" >/dev/null 2>&1` : `xclip -selection clipboard -t ${type} -i "$1" >/dev/null 2>&1`)
    : (tool === 'wl' ? 'printf "%s" "$1" | wl-copy --type text/uri-list >/dev/null 2>&1' : 'printf "%s" "$1" | xclip -selection clipboard -t text/uri-list -i >/dev/null 2>&1')
  const value = kind === 'image' ? paths[0] : paths.map(path => pathToFileURL(path).href).join('\r\n')
  const result = await spawn('sh', ['-c', command, 'sh', value], 10_000, signal)
  return result.code === 0 ? { ok: true } : { ok: false, error: result.stderr.trim().slice(0, 300) || `${tool === 'wl' ? 'wl-copy' : 'xclip'} exited ${result.code} (is it installed?)` }
}
