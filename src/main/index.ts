import { app, BrowserWindow, ipcMain, nativeTheme, net, protocol, shell } from 'electron'
import path from 'node:path'
import fs from 'node:fs'
import { pathToFileURL } from 'node:url'
import {
  clearFinishedJobs,
  createProject,
  deleteProject as deleteProjectRow,
  clearCharacterRef,
  deleteAsset,
  getAsset,
  getCharacter,
  getEpisode,
  getProject,
  getShot,
  insertAsset,
  listCharacters,
  listEpisodes,
  listJobs,
  listProjectAssets,
  listProjects,
  listScenes,
  listShots,
  listShotsByProject,
  openDatabase,
  pickCharacterImage,
  readSetting,
  listRefVideos,
  setStyleAnchor,
  updateEpisode,
  updateEpisodeGuidance,
  updateProject,
  updateShot,
  upsertCharacter,
  writeSetting
} from './db'
import { hasKey, deleteKey, getKey, setKey } from './keychain'
import { absMedia, ensureProjectDirs, findFfmpeg, mediaRoot, projectDir, relMedia, resolveMediaPath } from './media'
import { migrateSettings, probeGateway, readSettings, saveSettings, suggestRoles, testProvider } from './providers'
import { cancelJob, cancelJobs, deleteJobNow, enqueue, kick, purgeOrphanAssets, recoverInterrupted, retryJob } from './jobs'
import type { AppInfo, Project, ProjectBundle, ProviderSettings, StyleId } from '../shared/types'
import type { RawSettings } from './providers'
import { OMNI } from '../shared/video'

app.setName('yyds短剧工厂')

/**
 * 旧版应用名是「短剧工厂」，userData 目录跟着应用名走。改名后如果不搬，
 * 老用户打开会以为项目全丢了。Electron 在 ready 之前就可能把新目录建出来，
 * 所以这里逐项搬（而不是判断"新目录不存在"），并且必须在 ready 之前调用。
 */
function migrateLegacyUserData(): void {
  const legacy = path.join(app.getPath('appData'), '短剧工厂')
  const current = app.getPath('userData')
  if (current === legacy) return
  const legacyDb = path.join(legacy, 'studio.db')
  const currentDb = path.join(current, 'studio.db')
  // 旧库里才有数据、新库还没有，才需要搬
  if (!fs.existsSync(legacyDb) || fs.existsSync(currentDb)) return
  fs.mkdirSync(current, { recursive: true })
  let moved = 0
  for (const entry of fs.readdirSync(legacy)) {
    const from = path.join(legacy, entry)
    const to = path.join(current, entry)
    if (fs.existsSync(to)) continue
    try {
      fs.renameSync(from, to)
      moved++
    } catch {
      try {
        fs.cpSync(from, to, { recursive: true })
        moved++
      } catch {
        /* 单个文件搬不动不算失败，继续 */
      }
    }
  }
  console.log(`[migrate] 数据目录已迁移：${legacy} → ${current}（${moved} 项）`)
}

migrateLegacyUserData()

protocol.registerSchemesAsPrivileged([
  { scheme: 'media', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, bypassCSP: true } }
])

let win: BrowserWindow | null = null

function createWindow(): void {
  win = new BrowserWindow({
    width: 1180,
    height: 800,
    minWidth: 940,
    minHeight: 620,
    show: false,
    backgroundColor: '#f4f4f6',
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 16, y: 19 },
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      sandbox: false,
      contextIsolation: true,
      nodeIntegration: false
    }
  })

  win.once('ready-to-show', () => win?.show())

  if (process.env.ELECTRON_RENDERER_URL) {
    win.loadURL(process.env.ELECTRON_RENDERER_URL)
  } else {
    win.loadFile(path.join(__dirname, '../renderer/index.html'))
  }

  win.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url)
    return { action: 'deny' }
  })
}

if (process.env.STUDIO_DARK) nativeTheme.themeSource = 'dark'

app.whenReady().then(async () => {
  openDatabase(path.join(app.getPath('userData'), 'studio.db'))
  migrateSettings()
  fs.mkdirSync(mediaRoot(), { recursive: true })

  protocol.handle('media', async (req) => {
    const url = new URL(req.url)
    const rel = decodeURIComponent(url.pathname.replace(/^\//, ''))
    const abs = absMedia(rel)
    if (!abs.startsWith(mediaRoot())) return new Response('forbidden', { status: 403 })
    return net.fetch(pathToFileURL(abs).toString())
  })

  purgeOrphanAssets()
    .then((n) => {
      if (n) console.log(`[media] 清理了 ${n} 个已不属于任何镜头的素材`)
    })
    .catch((e) => console.error('[media] purge failed', e))

  const interrupted = recoverInterrupted()
  if (interrupted) console.log(`[jobs] ${interrupted} 个上次中断的任务已标记为失败`)

  registerIpc()
  // 只在显式给了输出目录时注册：给 dev 脚本逐页截图用（不占产品面）
  if (process.env.STUDIO_SHOT_DIR) {
    ipcMain.handle('debug:capture', async (_e, name: string) => {
      if (!win) return false
      const dir = process.env.STUDIO_SHOT_DIR as string
      fs.mkdirSync(dir, { recursive: true })
      const image = await win.webContents.capturePage()
      fs.writeFileSync(path.join(dir, String(name).replace(/[^\w.-]/g, '_')), image.toPNG())
      return true
    })
  }
  createWindow()
  kick()

  if (process.env.STUDIO_EVAL && win) {
    win.webContents.once('did-finish-load', async () => {
      await new Promise((r) => setTimeout(r, 900))
      try {
        const out = await win!.webContents.executeJavaScript(process.env.STUDIO_EVAL as string)
        console.log('[eval]', typeof out === 'string' ? out : JSON.stringify(out, null, 2))
      } catch (e) {
        console.error('[eval] failed', e)
      }
      app.quit()
    })
  }

  const seed: Promise<void> = process.env.STUDIO_DEMO
    ? import('./demo')
        .then((m) => m.seedDemo())
        .then(() => console.log('[demo] seed done'))
        .catch((e) => console.error('[demo] seed failed', e))
    : Promise.resolve()

  if (process.env.STUDIO_SHOT_DIR && win) {
    const { captureTour } = await import('./capture')
    win.webContents.once('did-finish-load', async () => {
      try {
        await seed
        await captureTour(win!, process.env.STUDIO_SHOT_DIR!)
        console.log('[shot] captured to', process.env.STUDIO_SHOT_DIR)
      } catch (e) {
        console.error('[shot] failed', e)
      } finally {
        app.quit()
      }
    })
  }

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

/* --------------------------------------------------------------------- ipc */

/** product rules for the two numbers a project is built from — enforced here, not only in the form */
const LIMITS = { episodeCount: [1, 40], secondsPerEpisode: [8, 90] } as const

function clampInt(n: unknown, [min, max]: readonly [number, number], fallback: number): number {
  const v = Math.round(Number(n))
  if (!Number.isFinite(v)) return fallback
  return Math.min(max, Math.max(min, v))
}

function registerIpc(): void {
  ipcMain.handle('app:info', (): AppInfo => ({
    version: app.getVersion(),
    dataDir: app.getPath('userData'),
    mediaDir: mediaRoot(),
    ffmpeg: Boolean(findFfmpeg())
  }))

  ipcMain.handle('settings:get', async (): Promise<ProviderSettings> => {
    const s = readSettings()
    return {
      llm: { ...s.llm, hasKey: await hasKey('llm') },
      tts: { ...s.tts, hasKey: await hasKey('tts') },
      gateway: readSetting('gateway', null),
      image: { ...s.image, hasKey: await hasKey('image') },
      video: { ...s.video, hasKey: await hasKey('video') }
    }
  })

  ipcMain.handle('settings:save', async (_e, patch) => {
    saveSettings(patch)
    return readSettings()
  })

  ipcMain.handle('settings:setKey', async (_e, slot: 'llm' | 'image' | 'video' | 'tts', secret: string) => {
    if (secret === '') await deleteKey(slot)
    else await setKey(slot, secret)
    return hasKey(slot)
  })

  ipcMain.handle('settings:importGateway', async (_e, input: { baseUrl: string; key?: string }) => {
    const baseUrl = String(input?.baseUrl ?? '').trim().replace(/\/$/, '')
    if (!baseUrl) throw new Error('先填网关地址，例：https://api.yydsrouter.com/v1')
    // 没填新 Key 就复用已经存着的那把（四个槽通常是同一把）
    const key =
      String(input?.key ?? '').trim() ||
      (await getKey('llm')) ||
      (await getKey('video')) ||
      (await getKey('image')) ||
      ''

    const probed = await probeGateway(baseUrl, key)
    const roles = suggestRoles(probed.models)
    if (!roles.llm) throw new Error('这个网关里没有可用的文本模型')

    // 只覆盖探测到的角色；没探测到的保持原样（比如网关没有视频模型）
    const cur = readSettings()
    const patch: Partial<RawSettings> = {
      llm: { ...cur.llm, mode: 'api', baseUrl, model: roles.llm }
    }
    if (roles.image) patch.image = { ...cur.image, mode: 'api', baseUrl, model: roles.image }
    if (roles.video)
      patch.video = { ...cur.video, mode: 'http', url: `${baseUrl}/videos`, model: roles.video, protocol: 'auto' }
    if (roles.tts) patch.tts = { ...cur.tts, mode: 'api', baseUrl, model: roles.tts }
    saveSettings(patch)
    if (key) for (const slot of ['llm', 'image', 'video', 'tts'] as const) await setKey(slot, key)

    writeSetting('gateway', { baseUrl, site: probed.site, models: probed.models })

    return { site: probed.site, models: probed.models, applied: roles, warning: probed.warning }
  })

  ipcMain.handle('settings:test', async (_e, slot: 'llm' | 'image' | 'video' | 'tts') => testProvider(slot))

  ipcMain.handle('projects:list', () => listProjects())
  ipcMain.handle('projects:get', (_e, id: string) => getProject(id))
  ipcMain.handle(
    'projects:create',
    (
      _e,
      input: { title: string; logline: string; style: StyleId; episodeCount: number; secondsPerEpisode: number }
    ) =>
      createProject({
        ...input,
        episodeCount: clampInt(input.episodeCount, LIMITS.episodeCount, 6),
        secondsPerEpisode: clampInt(input.secondsPerEpisode, LIMITS.secondsPerEpisode, 60)
      })
  )
  ipcMain.handle('projects:styleAnchor', (_e, id: string, assetId: string | null) =>
    setStyleAnchor(id, assetId)
  )
  ipcMain.handle('projects:update', (_e, id: string, patch: Partial<Project>) =>
    updateProject(id, {
      ...patch,
      ...(patch.episodeCount === undefined
        ? {}
        : { episodeCount: clampInt(patch.episodeCount, LIMITS.episodeCount, 6) }),
      ...(patch.secondsPerEpisode === undefined
        ? {}
        : { secondsPerEpisode: clampInt(patch.secondsPerEpisode, LIMITS.secondsPerEpisode, 60) })
    })
  )
  ipcMain.handle('projects:setBgm', async (_e, id: string, file: { name: string; dataUrl: string } | null) => {
    const project = getProject(id)
    if (!project) throw new Error('项目不存在')
    if (!file) {
      if (project.bgm) fs.rmSync(absMedia(project.bgm), { force: true })
      return updateProject(id, { bgm: null })
    }
    const m = /^data:(audio\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/=\s]+)$/i.exec(file.dataUrl)
    if (!m) throw new Error('只支持 MP3 / M4A / WAV / AAC 音频')
    const buf = Buffer.from(m[2].replace(/\s/g, ''), 'base64')
    if (!buf.length) throw new Error('音频是空的')
    if (buf.length > 30 * 1024 * 1024) throw new Error('音频太大（上限 30MB）')
    const dir = path.join(projectDir(id), 'audio')
    fs.mkdirSync(dir, { recursive: true })
    if (project.bgm) fs.rmSync(absMedia(project.bgm), { force: true })
    const ext = m[1].toLowerCase().replace('audio/', '').replace('mpeg', 'mp3').replace('mp4', 'm4a')
    const target = path.join(dir, `bgm-${Date.now()}.${ext}`)
    fs.writeFileSync(target, buf)
    return updateProject(id, { bgm: relMedia(target) })
  })

  ipcMain.handle('projects:delete', (_e, id: string) => {
    deleteProjectRow(id)
    const dir = path.join(mediaRoot(), 'projects', id)
    fs.rmSync(dir, { recursive: true, force: true })
  })
  ipcMain.handle('media:reveal', async (_e, target: string) => {
    const { abs, exists, isDir } = resolveMediaPath(target)
    if (!exists) return { ok: false, abs }
    // a file is *selected* in Finder; a folder is opened
    if (isDir) await shell.openPath(abs)
    else shell.showItemInFolder(abs)
    return { ok: true, abs }
  })

  ipcMain.handle('media:open', async (_e, target: string) => {
    const { abs, exists } = resolveMediaPath(target)
    if (!exists) return { ok: false, abs }
    const err = await shell.openPath(abs)
    return { ok: !err, abs, error: err || undefined }
  })

  ipcMain.handle('bundle:get', (_e, projectId: string): ProjectBundle => {
    const project = getProject(projectId)
    if (!project) throw new Error('项目不存在')
    return {
      project,
      episodes: listEpisodes(projectId),
      scenes: listScenes(projectId),
      characters: listCharacters(projectId),
      shots: listShotsByProject(projectId),
      assets: listProjectAssets(projectId),
      jobs: listJobs(projectId)
    }
  })

  ipcMain.handle('episodes:update', (_e, id: string, patch) =>
    // only touching the script makes it "edited": renaming an episode is not a rewrite
    updateEpisode(id, patch.script === undefined ? { ...patch } : { ...patch, edited: 1 })
  )
  ipcMain.handle('episodes:guidance', (_e, id: string, text: string) => updateEpisodeGuidance(id, text))
  ipcMain.handle('episodes:outline', (_e, projectId: string) =>
    enqueue('script:outline', projectId, '生成分集大纲', { projectId })
  )
  ipcMain.handle('episodes:script', (_e, projectId: string, episodeId: string) =>
    enqueue('script:episode', projectId, `生成第 ${getEpisode(episodeId)?.idx ?? '?'} 集剧本`, { episodeId })
  )

  ipcMain.handle('episodes:rewrite', (_e, projectId: string, episodeId: string, raw: string) => {
    const text = String(raw ?? '')
    if (!text.trim()) throw new Error('原文是空的')
    if (text.length > 200_000) throw new Error('原文太长（上限 20 万字），先挑一章再试')
    return enqueue('script:rewrite', projectId, '导入原文改写剧本', { episodeId, raw: text })
  })

  ipcMain.handle('scenes:master', (_e, projectId: string, sceneId: string) =>
    enqueue('scene:master', projectId, '生成场景主镜（双人）', { sceneId })
  )

  ipcMain.handle('scenes:image', (_e, projectId: string, sceneId: string) =>
    enqueue('scene:image', projectId, '生成场景定场图', { sceneId })
  )

  ipcMain.handle('characters:extract', (_e, projectId: string, episodeId?: string) =>
    enqueue('character:extract', projectId, '从剧本提取角色', { episodeId: episodeId ?? '' })
  )
  ipcMain.handle('characters:update', (_e, projectId: string, input) => upsertCharacter({ ...input, projectId }))
  ipcMain.handle('characters:images', (_e, projectId: string, characterId: string, variants = 1) => {
    const n = clampInt(variants, [1, 6], 1)
    return enqueue('character:image', projectId, `生成角色设定图 ×${n}`, {
      characterId,
      variants: String(n)
    })
  })
  ipcMain.handle('characters:pick', (_e, characterId: string, assetId: string) => pickCharacterImage(characterId, assetId))

  ipcMain.handle(
    'characters:upload',
    async (_e, projectId: string, characterId: string, file: { name: string; dataUrl: string }) => {
      const character = getCharacter(characterId)
      if (!character) throw new Error('角色不存在')
      const m = /^data:image\/(png|jpeg|jpg|webp);base64,([A-Za-z0-9+/=\s]+)$/i.exec(file.dataUrl)
      if (!m) throw new Error('只支持 PNG / JPEG / WebP 图片')
      const buf = Buffer.from(m[2].replace(/\s/g, ''), 'base64')
      if (!buf.length) throw new Error('图片是空的')
      if (buf.length > 12 * 1024 * 1024) throw new Error('图片太大（单张上限 12MB）')
      await ensureProjectDirs(projectId)
      const ext = m[1].toLowerCase().replace('jpeg', 'jpg')
      const target = path.join(projectDir(projectId), 'characters', `ref-${Date.now()}-${Math.round(Math.random() * 1e4)}.${ext}`)
      await fs.promises.writeFile(target, buf)
      const asset = insertAsset({
        projectId,
        ownerKind: 'character',
        ownerId: characterId,
        kind: 'image',
        path: relMedia(target),
        prompt: file.name || '上传的参考图',
        model: 'upload',
        source: 'upload'
      })
      // the first picture a character ever gets becomes its locked base
      if (!character.refAssetId) pickCharacterImage(characterId, asset.id)
      // an uploaded picture is a strong style statement: follow it unless the user says otherwise
      if (character.styleSource === 'project') {
        upsertCharacter({
          id: characterId,
          projectId,
          name: character.name,
          description: character.description,
          appearance: character.appearance,
          styleSource: 'reference'
        })
      }
      return asset
    }
  )

  ipcMain.handle('characters:removeAsset', async (_e, assetId: string) => {
    const asset = deleteAsset(assetId)
    if (!asset) return
    await fs.promises.rm(absMedia(asset.path), { force: true })
    const owner = listCharacters(asset.projectId).find((c) => c.refAssetId === assetId)
    if (owner) clearCharacterRef(owner.id)
  })

  ipcMain.handle('shots:list', (_e, episodeId: string) => listShots(episodeId))
  ipcMain.handle('shots:breakdown', (_e, projectId: string, episodeId: string) =>
    enqueue('shot:breakdown', projectId, '生成分镜表', { episodeId })
  )
  ipcMain.handle('shots:update', (_e, id: string, patch) => updateShot(id, patch))
  ipcMain.handle('shots:keyframe', (_e, projectId: string, shotId: string) =>
    enqueue('shot:keyframe', projectId, '生成关键帧', { shotId })
  )
  ipcMain.handle('shots:video', (_e, projectId: string, shotId: string) =>
    enqueue('shot:video', projectId, '生成片段', { shotId })
  )
  ipcMain.handle('shots:keyframes', (_e, projectId: string, shotIds: string[]) => {
    shotIds.forEach((shotId) => enqueue('shot:keyframe', projectId, '生成关键帧', { shotId }))
    return shotIds.length
  })
  ipcMain.handle('shots:videos', (_e, projectId: string, shotIds: string[]) => {
    shotIds.forEach((shotId) => enqueue('shot:video', projectId, '生成片段', { shotId }))
    return shotIds.length
  })

  /** reference clips: an uploaded file, or a copy of a clip this project already generated */
  ipcMain.handle(
    'shots:uploadRefVideo',
    async (_e, projectId: string, shotId: string, file: { name: string; dataUrl: string }) => {
      const shot = getShot(shotId)
      if (!shot) throw new Error('镜头不存在')
      assertRefRoom(shotId)
      const m = /^data:(video\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/=\s]+)$/i.exec(file.dataUrl)
      if (!m) throw new Error('只支持 MP4 / MOV / WebM / MKV 视频')
      const mime = m[1].toLowerCase()
      if (!(OMNI.videoMimes as readonly string[]).includes(mime)) {
        throw new Error(`不支持的视频格式：${mime}（只支持 MP4 / MOV / WebM / MKV）`)
      }
      const buf = Buffer.from(m[2].replace(/\s/g, ''), 'base64')
      if (!buf.length) throw new Error('视频是空的')
      if (buf.length > OMNI.videoMaxBytes) {
        throw new Error(`视频太大（单条上限 ${Math.round(OMNI.videoMaxBytes / 1024 / 1024)}MB）`)
      }
      await ensureProjectDirs(projectId)
      const ext = mime === 'video/quicktime' ? 'mov' : mime.split('/')[1]
      const target = path.join(projectDir(projectId), 'videos', `ref-${Date.now()}-${Math.round(Math.random() * 1e4)}.${ext}`)
      await fs.promises.writeFile(target, buf)
      return insertAsset({
        projectId,
        ownerKind: 'shot-ref',
        ownerId: shotId,
        kind: 'video',
        path: relMedia(target),
        prompt: file.name || '上传的参考视频',
        model: 'upload',
        source: 'upload'
      })
    }
  )

  ipcMain.handle('shots:pickRefVideo', async (_e, projectId: string, shotId: string, assetId: string) => {
    const shot = getShot(shotId)
    if (!shot) throw new Error('镜头不存在')
    assertRefRoom(shotId)
    const src = getAsset(assetId)
    if (!src || src.kind !== 'video') throw new Error('这条片段不存在')
    const from = absMedia(src.path)
    if (!fs.existsSync(from)) throw new Error('这条片段的文件已经不在了')
    await ensureProjectDirs(projectId)
    const ext = (src.path.split('.').pop() ?? 'mp4').toLowerCase()
    const target = path.join(
      projectDir(projectId),
      'videos',
      `ref-${Date.now()}-${Math.round(Math.random() * 1e4)}.${ext}`
    )
    // a copy, not a link: every asset row owns exactly one file, so deleting
    // either side can never take the other's pixels with it
    await fs.promises.copyFile(from, target)
    const srcShot = getShot(src.ownerId)
    const srcEp = srcShot ? getEpisode(srcShot.episodeId) : null
    const label = srcShot ? `取自第 ${srcEp?.idx ?? '?'} 集 #${String(srcShot.idx).padStart(2, '0')}` : '取自已有片段'
    return insertAsset({
      projectId,
      ownerKind: 'shot-ref',
      ownerId: shotId,
      kind: 'video',
      path: relMedia(target),
      prompt: label,
      model: 'copy'
    })
  })

  ipcMain.handle('shots:removeRefVideo', async (_e, assetId: string) => {
    const asset = getAsset(assetId)
    if (!asset || asset.ownerKind !== 'shot-ref') return
    deleteAsset(assetId)
    await fs.promises.rm(absMedia(asset.path), { force: true })
  })

  ipcMain.handle('jobs:list', (_e, projectId?: string) => listJobs(projectId))
  ipcMain.handle('jobs:retry', (_e, id: string) => retryJob(id))
  ipcMain.handle('jobs:clear', (_e, projectId?: string) => clearFinishedJobs(projectId))
  ipcMain.handle('jobs:delete', (_e, id: string) => deleteJobNow(id))
  ipcMain.handle('jobs:cancel', (_e, id: string) => cancelJob(id))
  ipcMain.handle('jobs:cancelMany', (_e, ids: string[]) => cancelJobs(ids))

  ipcMain.handle(
    'export:timeline',
    (_e, projectId: string, episodeId?: string, subtitles?: boolean, voice?: boolean) => {
      // 默认不开 TTS：视频模型自己带人声与环境音，TTS 只在显式要求时用
      const bits = [subtitles === false ? '' : '字幕', voice === true ? 'TTS配音' : ''].filter(Boolean)
      return enqueue('export:timeline', projectId, `导出时间线${bits.length ? ` · ${bits.join('+')}` : ''}`, {
        episodeId: episodeId ?? '',
        subtitles: subtitles === false ? '0' : '1',
        voice: voice === true ? '1' : '0'
      })
    }
  )

  ipcMain.handle('assets:insert', (_e, input) => insertAsset(input))
}

/** omni takes at most three reference clips per request; asking for a fourth is a wasted round-trip */
function assertRefRoom(shotId: string): void {
  if (listRefVideos(shotId).length >= OMNI.maxVideos) {
    throw new Error(`一个镜头最多 ${OMNI.maxVideos} 条参考视频，先删掉一条再加`)
  }
}
