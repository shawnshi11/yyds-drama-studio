import { app, BrowserWindow, nativeImage } from 'electron'
import { execFile, spawn } from 'node:child_process'
import fs from 'node:fs/promises'
import fsSync from 'node:fs'
import path from 'node:path'
import { promisify } from 'node:util'

const run = promisify(execFile)

export class Canceled extends Error {
  constructor() {
    super('任务已取消')
    this.name = 'Canceled'
  }
}

export function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw new Canceled()
}

export function mediaRoot(): string {
  return path.join(app.getPath('userData'), 'media')
}

export function projectDir(projectId: string): string {
  return path.join(mediaRoot(), 'projects', projectId)
}

export async function ensureProjectDirs(projectId: string): Promise<void> {
  for (const sub of ['characters', 'keyframes', 'videos', 'exports']) {
    await fs.mkdir(path.join(projectDir(projectId), sub), { recursive: true })
  }
}

/** absolute path for a stored relative asset path */
export function absMedia(rel: string): string {
  return path.join(mediaRoot(), rel)
}

export function relMedia(abs: string): string {
  return path.relative(mediaRoot(), abs)
}

/**
 * Assets in the database are stored relative to the media root; folders handed to
 * the UI (data dir, media dir) are absolute. Everything that touches the Finder
 * goes through here, so a relative path can never reach `shell` unresolved.
 */
export function resolveMediaPath(target: string): { abs: string; exists: boolean; isDir: boolean } {
  const abs = path.isAbsolute(target) ? target : path.join(mediaRoot(), target)
  try {
    const st = fsSync.statSync(abs)
    return { abs, exists: true, isDir: st.isDirectory() }
  } catch {
    return { abs, exists: false, isDir: false }
  }
}

/* ------------------------------------------------------------------- ffmpeg */

let ffmpegPath: string | null = null

export function findFfmpeg(): string | null {
  if (ffmpegPath) return ffmpegPath
  const candidates = [
    '/opt/homebrew/bin/ffmpeg',
    '/usr/local/bin/ffmpeg',
    '/usr/bin/ffmpeg',
    path.join(app.getPath('home'), 'bin/ffmpeg')
  ]
  for (const c of candidates) {
    try {
      fsSync.accessSync(c, fsSync.constants.X_OK)
      ffmpegPath = c
      return c
    } catch {
      /* keep looking */
    }
  }
  return null
}

/** 给 providers 用的裸 ffmpeg（配音的离线静音轨等） */
export function ffmpegPipe(args: string[], signal?: AbortSignal): Promise<void> {
  return ffmpeg(args, signal)
}

async function ffmpeg(args: string[], signal?: AbortSignal): Promise<void> {
  const bin = findFfmpeg()
  if (!bin) throw new Error('未找到 ffmpeg，无法生成或合并视频')
  throwIfAborted(signal)
  if (!signal) {
    try {
      await run(bin, args, { maxBuffer: 1024 * 1024 * 32 })
    } catch (e) {
      // ffmpeg 的输出就是唯一的线索，丢掉 stderr 等于让失败无法诊断
      const tail = String((e as { stderr?: string }).stderr ?? '').trim().split('\n').slice(-6).join(' | ')
      throw new Error(`ffmpeg 失败：${tail || (e as Error).message}`)
    }
    return
  }
  // abortable: a long concat/zoompan must die when the user hits 停止
  await new Promise<void>((resolve, reject) => {
    const child = spawn(bin, args, { stdio: ['ignore', 'ignore', 'pipe'] })
    let stderr = ''
    child.stderr?.on('data', (c: Buffer) => {
      stderr = (stderr + c.toString()).slice(-4000)
    })
    const onAbort = () => {
      child.kill('SIGKILL')
      reject(new Canceled())
    }
    signal.addEventListener('abort', onAbort, { once: true })
    child.on('error', (e) => {
      signal.removeEventListener('abort', onAbort)
      reject(e)
    })
    child.on('close', (code) => {
      signal.removeEventListener('abort', onAbort)
      if (signal.aborted) reject(new Canceled())
      else if (code === 0) resolve()
      else {
        const tail = stderr.trim().split('\n').slice(-6).join(' | ')
        reject(new Error(`ffmpeg 退出码 ${code}：${tail || '（无输出）'}`))
      }
    })
  })
}

/* ------------------------------------------------------------- svg → raster */

/**
 * Render an SVG string to a PNG file using an offscreen window.
 * Keeps the mock pipeline honest: real raster files land on disk, so previews,
 * ffmpeg and export all consume exactly what a paid model would have returned.
 */
export async function svgToPng(svg: string, width: number, height: number, outFile: string): Promise<void> {
  await fs.mkdir(path.dirname(outFile), { recursive: true })
  const win = new BrowserWindow({
    show: false,
    width,
    height,
    frame: false,
    transparent: false,
    backgroundColor: '#101014',
    webPreferences: { offscreen: false, javascript: false }
  })
  try {
    const html = `<!doctype html><html><head><meta charset="utf-8"><style>
      html,body{margin:0;padding:0;background:#101014;overflow:hidden}
      svg{display:block;width:${width}px;height:${height}px}
    </style></head><body>${svg}</body></html>`
    await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html))
    await new Promise((r) => setTimeout(r, 140))
    const image = await win.webContents.capturePage({ x: 0, y: 0, width, height })
    const png = image.toPNG()
    if (png.length < 100) throw new Error('渲染失败：截图为空')
    await fs.writeFile(outFile, png)
  } finally {
    win.destroy()
  }
}

/**
 * The image and video gateways only accept jpeg/png. Uploaded references can be
 * webp, so anything else is converted once and the converted file is what gets
 * sent — refusing the picture would drop the character instead.
 */
export async function webSafeImage(abs: string): Promise<string> {
  let buf: Buffer
  try {
    buf = await fs.readFile(abs)
  } catch {
    throw new Error(`参考图不见了：${path.basename(abs)}`)
  }
  const head = buf.subarray(0, 12)
  if (head.subarray(0, 3).toString('hex') === 'ffd8ff') return abs
  if (head.subarray(0, 4).toString('hex') === '89504e47') return abs
  const image = nativeImage.createFromPath(abs)
  if (image.isEmpty()) throw new Error(`这张图读不出像素，请换成 PNG / JPEG：${path.basename(abs)}`)
  const target = abs.replace(/\.[a-z0-9]+$/i, '') + '.png'
  await fs.writeFile(target, image.toPNG())
  return target
}

/**
 * Providers hand back whatever the model produced — often JPEG under a `.png`
 * name. Sniff the magic bytes and keep the extension honest.
 */
export async function saveImageBytes(outFile: string, buf: Buffer): Promise<string> {
  const ext = buf.subarray(0, 4).toString('hex')
  const real =
    ext.startsWith('ffd8ff') ? 'jpg' : ext.startsWith('89504e47') ? 'png' : buf.subarray(8, 12).toString() === 'WEBP' ? 'webp' : 'png'
  const target = outFile.replace(/\.[a-z0-9]+$/i, '') + '.' + real
  await fs.mkdir(path.dirname(target), { recursive: true })
  await fs.writeFile(target, buf)
  if (target !== outFile) await fs.rm(outFile, { force: true })
  return target
}

/** delete a media file by its stored (media-root relative) path */
export async function removeMediaFile(relPath: string): Promise<void> {
  const abs = absMedia(relPath)
  if (!abs.startsWith(mediaRoot())) return
  await fs.rm(abs, { force: true })
}

export async function downloadTo(
  url: string,
  outFile: string,
  timeoutMs = 300_000,
  signal?: AbortSignal
): Promise<void> {
  let res: Response
  const timeout = AbortSignal.timeout(timeoutMs)
  try {
    res = await fetch(url, { signal: signal ? AbortSignal.any([timeout, signal]) : timeout })
  } catch (e) {
    const name = (e as Error)?.name
    if (signal?.aborted) throw new Canceled()
    if (name === 'TimeoutError' || name === 'AbortError') {
      throw new Error(`下载超时（${Math.round(timeoutMs / 1000)} 秒）：${url}`)
    }
    throw e
  }
  if (!res.ok) throw new Error(`下载失败 ${res.status}：${url}`)
  const buf = Buffer.from(await res.arrayBuffer())
  await fs.writeFile(outFile, buf)
}

/* --------------------------------------------------------- mock / ken burns */

/** A real, playable mp4 built from a still: slow ken-burns push-in. */
export async function kenBurnsVideo(
  imageFile: string,
  outFile: string,
  seconds: number,
  signal?: AbortSignal,
  size = { w: 720, h: 1280 }
): Promise<void> {
  await fs.mkdir(path.dirname(outFile), { recursive: true })
  const frames = Math.max(1, Math.round(seconds * 30))
  const vf =
    `scale=${size.w}:${size.h}:force_original_aspect_ratio=increase,crop=${size.w}:${size.h},` +
    `zoompan=z='min(1+0.0016*on,1.22)':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=1:s=${size.w}x${size.h}:fps=30,` +
    `format=yuv420p`
  await ffmpeg([
    '-y',
    '-loop', '1',
    '-framerate', '30',
    '-i', imageFile,
    '-t', String(seconds),
    '-vf', vf,
    '-frames:v', String(frames),
    '-c:v', 'libx264',
    '-preset', 'veryfast',
    '-crf', '23',
    '-movflags', '+faststart',
    outFile
  ], signal)
}

/** 视频的最后一帧：给下一镜当空间/光向的参照 */
export async function extractLastFrame(video: string, outFile: string, signal?: AbortSignal): Promise<string | null> {
  try {
    await fs.mkdir(path.dirname(outFile), { recursive: true })
    await ffmpeg(
      ['-y', '-sseof', '-0.3', '-i', video, '-frames:v', '1', '-q:v', '3', outFile],
      signal
    )
    return outFile
  } catch {
    return null
  }
}

/** 片段有没有音轨（omni 出的都有；mock 的 ken-burns 没有） */
export async function hasAudio(file: string): Promise<boolean> {
  const bin = findFfmpeg()
  if (!bin) return false
  try {
    const { stdout } = await run(bin.replace(/ffmpeg$/, 'ffprobe'), [
      '-v', 'error', '-select_streams', 'a', '-show_entries', 'stream=index', '-of', 'csv=p=0', file
    ])
    return Boolean(stdout.trim())
  } catch {
    return false
  }
}

/** real length of a clip on disk — the subtitle clock must follow the file, not the plan */
export async function probeDuration(file: string): Promise<number | null> {
  const bin = findFfmpeg()
  if (!bin) return null
  try {
    const { stdout } = await run(bin.replace(/ffmpeg$/, 'ffprobe'), [
      '-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', file
    ])
    const n = Number.parseFloat(stdout.trim())
    return Number.isFinite(n) && n > 0 ? n : null
  } catch {
    return null
  }
}

/**
 * 把台词配音与背景音乐混进成片。
 * - 每条配音按镜头起点用 adelay 定位；比镜头长就 atempo 压一下（≤1.35，再长就让它压过切点，短剧里这很正常）
 * - BGM 循环铺底、音量 0.35，人声不衰减
 * - 视频轨直接 copy，不再编码
 */
export async function muxAudio(
  videoFile: string,
  voices: { file: string; startSec: number; maxSec: number }[],
  bgmPath: string | null,
  signal?: AbortSignal
): Promise<void> {
  if (!voices.length && !bgmPath) return
  const args: string[] = ['-y', '-i', videoFile]
  const parts: string[] = []
  const labels: string[] = []

  for (let i = 0; i < voices.length; i++) {
    const v = voices[i]
    args.push('-i', v.file)
    const dur = (await probeDuration(v.file)) ?? v.maxSec
    const ratio = v.maxSec > 0 && dur > v.maxSec ? Math.min(1.35, dur / v.maxSec) : 1
    const delay = Math.max(0, Math.round(v.startSec * 1000))
    const chain = [ratio > 1.01 ? `atempo=${ratio.toFixed(3)}` : '', `adelay=${delay}:all=1`, 'volume=1.0']
      .filter(Boolean)
      .join(',')
    parts.push(`[${i + 1}:a]${chain}[vo${i}]`)
    labels.push(`[vo${i}]`)
  }
  if (voices.length) parts.push(`${labels.join('')}amix=inputs=${voices.length}:normalize=0[voice]`)

  if (bgmPath) {
    args.push('-stream_loop', '-1', '-i', bgmPath)
    parts.push(`[${voices.length + 1}:a]volume=0.35[bgm]`)
  }
  // 人声叠 BGM 容易顶到 0dB 削波，最后统一过一遍限幅
  if (voices.length && bgmPath) parts.push('[voice][bgm]amix=inputs=2:normalize=0,alimiter=limit=0.95[aout]')
  else if (voices.length) parts.push('[voice]alimiter=limit=0.95[aout]')
  else if (bgmPath) {
    // 没有 TTS 时，成片里已经有视频模型自己说的人声与环境音，只把 BGM 叠上去
    parts.push('[0:a][bgm]amix=inputs=2:normalize=0,alimiter=limit=0.95[aout]')
  } else parts.push('[bgm]anull[aout]')

  const mixed = videoFile.replace(/\.mp4$/, '.audio.mp4')
  args.push(
    '-filter_complex', parts.join(';'),
    '-map', '0:v',
    '-map', '[aout]',
    '-shortest',
    '-c:v', 'copy',
    '-c:a', 'aac',
    '-b:a', '160k',
    '-movflags', '+faststart',
    mixed
  )
  await ffmpeg(args, signal)
  await fs.rename(mixed, videoFile)
}

/* ------------------------------------------------------------------- export */

let subtitleFilter: boolean | null = null

/** the `ass` filter needs libass; a build without it cannot burn subtitles in */
export async function hasSubtitleFilter(): Promise<boolean> {
  if (subtitleFilter !== null) return subtitleFilter
  const bin = findFfmpeg()
  if (!bin) return (subtitleFilter = false)
  try {
    const { stdout } = await run(bin, ['-hide_banner', '-filters'])
    subtitleFilter = /(^|\s)ass\s/.test(stdout)
  } catch {
    subtitleFilter = false
  }
  return subtitleFilter
}

/** a filtergraph argument is not a plain path: : , ' [ ] \ all mean something there */
function escapeFilterPath(file: string): string {
  return file.replace(/\\/g, '\\\\').replace(/:/g, '\\:').replace(/'/g, "\\'").replace(/\[/g, '\\[').replace(/\]/g, '\\]')
}

/** Concatenate clips in order into a single playable mp4 (normalised to 720x1280). */
export async function concatVideos(
  files: string[],
  outFile: string,
  opts: { signal?: AbortSignal; assPath?: string | null } = {}
): Promise<void> {
  await fs.mkdir(path.dirname(outFile), { recursive: true })
  if (!files.length) throw new Error('没有可合并的片段')

  // 第一遍：拼成一条 16:9 的片子（便宜操作：只 scale + pad）
  // 第二遍：竖屏补边（放大模糊当底）+ 烧字幕，一次做完
  // 早先是「每个片段都 split/scale/crop/gblur/overlay」，14 段就把 ffmpeg 拖死了（退出码 254）
  const flat = outFile.replace(/\.mp4$/, '.flat.mp4')
  {
    // 影音一起拼：omni 出的片段自带人声与环境音，丢掉它等于白花那份钱
    const audio = await Promise.all(files.map((f) => hasAudio(f)))
    const inputs: string[] = []
    files.forEach((f) => inputs.push('-i', f))
    let silentInputs = files.length
    for (let i = 0; i < files.length; i++) {
      if (audio[i]) continue
      const dur = (await probeDuration(files[i])) ?? 3
      inputs.push('-t', dur.toFixed(3), '-f', 'lavfi', '-i', 'anullsrc=channel_layout=stereo:sample_rate=48000')
      silentInputs = i // 仅标记用过
    }
    void silentInputs
    let next = files.length
    const audioLabel = files.map((_, i) => {
      if (audio[i]) return `[${i}:a]aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo[a${i}]`
      const idx = next++
      return `[${idx}:a]aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo[a${i}]`
    })
    const filters = files
      .map(
        (_, i) =>
          `[${i}:v]scale=1280:720:force_original_aspect_ratio=decrease,pad=1280:720:(ow-iw)/2:(oh-ih)/2:color=black,setsar=1,fps=30[v${i}]`
      )
      .join(';')
    // concat 要的是「逐段交错」的输入顺序：v0,a0,v1,a1,…
    const pairs = files.map((_, i) => `[v${i}][a${i}]`).join('')
    await ffmpeg(
      [
        '-y',
        ...inputs,
        '-filter_complex',
        `${filters};${audioLabel.join(';')};${pairs}concat=n=${files.length}:v=1:a=1[out][outa]`,
        '-map', '[out]',
        '-map', '[outa]',
        '-c:v', 'libx264',
        '-preset', 'veryfast',
        '-crf', '20',
        '-pix_fmt', 'yuv420p',
        '-c:a', 'aac',
        '-b:a', '160k',
        '-movflags', '+faststart',
        flat
      ],
      opts.signal
    )
  }

  const graph = [
    '[0:v]fps=30,setsar=1,split=2[bs][fs]',
    '[bs]scale=720:1280:force_original_aspect_ratio=increase,crop=720:1280,gblur=sigma=24,eq=brightness=-0.12[bg]',
    '[fs]scale=720:1280:force_original_aspect_ratio=decrease[fg]',
    '[bg][fg]overlay=(W-w)/2:(H-h)/2[base]',
    opts.assPath ? `[base]ass='${escapeFilterPath(opts.assPath)}'[out]` : '[base]null[out]'
  ].join(';')

  await ffmpeg(
    [
      '-y',
      '-i', flat,
      '-filter_complex', graph,
      '-map', '[out]',
      '-map', '0:a?',
      '-c:a', 'copy',
      '-c:v', 'libx264',
      '-preset', 'veryfast',
      '-crf', '20',
      '-pix_fmt', 'yuv420p',
      '-movflags', '+faststart',
      outFile
    ],
    opts.signal
  )
  await fs.rm(flat, { force: true })
}
