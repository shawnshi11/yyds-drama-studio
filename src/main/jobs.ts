import path from 'node:path'
import fs from 'node:fs/promises'
import { BrowserWindow } from 'electron'
import {
  createJob,
  deleteAsset,
  deleteJob,
  listShotAssetsWithoutLiveOwner,
  reassignAssetOwner,
  failInterruptedJobs,
  getAsset,
  getJob,
  getEpisode,
  getProject,
  getShot,
  insertAsset,
  listCharacters,
  listProjectAssets,
  listEpisodes,
  listProjects,
  listRefVideos,
  listScenes,
  getScene,
  setSceneAsset,
  setSceneMaster,
  upsertScene,
  listShots,
  listShotsByProject,
  nextQueuedJob,
  pickCharacterImage,
  replaceShots,
  setJobStatus,
  updateShot,
  upsertCharacter,
  upsertEpisode
} from './db'
import {
  absMedia,
  ensureProjectDirs,
  concatVideos,
  extractLastFrame,
  hasSubtitleFilter,
  muxAudio,
  probeDuration,
  projectDir,
  relMedia,
  removeMediaFile,
  throwIfAborted
} from './media'
import {
  extractCharactersFrom,
  generateEpisodeScript,
  generateOutline,
  generateStoryboard,
  imageForScene,
  repairStoryboard,
  synthesizeVoice,
  rewriteScript,
  imageForCharacter,
  imageForKeyframe,
  videoForShot
} from './providers'
import { coverage, parseScriptLines, type ScriptLine } from '../shared/script'
import { matchCast, OMNI, orderShots, resolveCast } from '../shared/video'
import { buildCues, formatAss, formatSrt, subtitleText } from '../shared/subtitle'
import type { Asset, Character, Job, JobType, Shot, ShotDraft } from '../shared/types'

type Payload = Record<string, string>

function broadcast(channel: string, payload: unknown): void {
  for (const win of BrowserWindow.getAllWindows()) win.webContents.send(channel, payload)
}

export function enqueue(
  type: JobType,
  projectId: string,
  label: string,
  payload: Payload
): Job {
  const job = createJob({ projectId, type, label, payload })
  broadcast('jobs:changed', job)
  kick()
  return job
}

/**
 * Two lanes instead of one queue: a six-minute video used to block every
 * keyframe and script behind it. Each lane still runs one job at a time.
 */
interface Lane {
  id: string
  types?: JobType[]
  excludeTypes?: JobType[]
  busy: boolean
}

const LANES: Lane[] = [
  { id: 'video', types: ['shot:video'], busy: false },
  { id: 'default', excludeTypes: ['shot:video'], busy: false }
]

/**
 * Run at startup, before the queue starts: anything still marked `running` lost
 * its worker when the app quit, and would otherwise show a spinner forever.
 */
export function recoverInterrupted(): number {
  const n = failInterruptedJobs('应用上次退出时被中断，可重跑')
  if (n > 0) broadcast('jobs:changed', null)
  return n
}

export function kick(): void {
  for (const lane of LANES) {
    if (lane.busy) continue
    lane.busy = true
    setImmediate(() => loop(lane))
  }
}

/** one AbortController per running job: the 停止 button aborts through the whole call stack */
const active = new Map<string, AbortController>()

async function loop(lane: Lane): Promise<void> {
  for (;;) {
    const job = nextQueuedJob({ types: lane.types, excludeTypes: lane.excludeTypes })
    if (!job) {
      lane.busy = false
      return
    }
    // the user may have canceled it while it sat in the queue
    const fresh = getJob(job.id)
    if (!fresh || fresh.status !== 'queued') continue

    const controller = new AbortController()
    active.set(job.id, controller)
    setJobStatus(job.id, 'running')
    broadcast('jobs:changed', { ...job, status: 'running', error: null })

    let error: string | null = null
    try {
      await execute(job, controller.signal)
    } catch (e) {
      error = e instanceof Error ? e.message : String(e)
    } finally {
      active.delete(job.id)
    }

    const canceled = controller.signal.aborted
    const status = canceled ? 'canceled' : error ? 'failed' : 'done'
    setJobStatus(job.id, status, canceled ? null : error)
    broadcast('jobs:changed', { ...job, status, error: canceled ? null : error })
    broadcast('data:changed', job.projectId)
  }
}

/**
 * Pictures and clips whose shot no longer exists — left behind by an earlier
 * storyboard rebuild. Deleted together with their files, so a project's media
 * folder matches what the board actually shows.
 */
export async function purgeOrphanAssets(): Promise<number> {
  let removed = 0
  for (const project of listProjects()) {
    const dead = listShotAssetsWithoutLiveOwner(project.id)
    if (!dead.length) continue
    const shots = listShotsByProject(project.id)
    for (const asset of dead) {
      // a reference clip is never a shot's current keyframe/clip, so it has no second life
      const holder =
        asset.ownerKind === 'shot-ref'
          ? undefined
          : shots.find((s) => s.keyframeAssetId === asset.id || s.videoAssetId === asset.id)
      if (holder) {
        // still in use by a newer shot: make the asset say so, then keep it
        reassignAssetOwner(asset.id, holder.id, asset.kind === 'video' ? 'shot-video' : 'shot')
        continue
      }
      deleteAsset(asset.id)
      await removeMediaFile(asset.path)
      removed++
    }
  }
  return removed
}

export function cancelJob(id: string): void {
  const job = getJob(id)
  if (!job) return
  if (job.status === 'queued') {
    setJobStatus(id, 'canceled', null)
    broadcast('jobs:changed', { ...job, status: 'canceled', error: null })
    return
  }
  if (job.status === 'running') {
    const controller = active.get(id)
    if (controller && !controller.signal.aborted) controller.abort()
    setJobStatus(id, 'canceled', null)
    broadcast('jobs:changed', { ...job, status: 'canceled', error: null })
  }
}

export function cancelJobs(ids: string[]): number {
  let n = 0
  for (const id of ids) {
    const job = getJob(id)
    if (job && (job.status === 'queued' || job.status === 'running')) {
      cancelJob(id)
      n++
    }
  }
  return n
}

async function execute(job: Job, signal: AbortSignal): Promise<void> {
  const p = getProject(job.projectId)
  if (!p) throw new Error('项目不存在')
  await ensureProjectDirs(p.id)
  const payload = job.payload as Payload


  switch (job.type) {
    case 'script:outline': {
      const outline = await generateOutline(p, signal)
      const existing = listEpisodes(p.id)
      outline.data.episodes.forEach((e, i) => {
        const prev = existing.find((x) => x.idx === i + 1)
        upsertEpisode({
          id: prev?.id,
          projectId: p.id,
          idx: i + 1,
          title: e.title,
          summary: e.summary,
          script: prev?.script ?? '',
          edited: prev?.edited ?? 0
        })
      })
      return
    }

    case 'script:episode': {
      const ep = getEpisode(payload.episodeId)
      if (!ep) throw new Error('分集不存在')
      const result = await generateEpisodeScript(p, ep, signal)
      const script = result.data
      upsertEpisode({
        id: ep.id,
        projectId: p.id,
        idx: ep.idx,
        title: script.title || ep.title,
        summary: script.summary || ep.summary,
        script: script.script,
        edited: 0
      })
      for (const c of script.characters) {
        upsertCharacter({
          projectId: p.id,
          name: c.name,
          description: c.description,
          appearance: c.appearance
        })
      }
      return
    }

    case 'script:rewrite': {
      const ep = getEpisode(payload.episodeId)
      if (!ep) throw new Error('分集不存在')
      const raw = String(payload.raw ?? '').trim()
      if (!raw) throw new Error('没有可改写的原文')
      const result = await rewriteScript(p, ep, raw, signal)
      upsertEpisode({
        id: ep.id,
        projectId: p.id,
        idx: ep.idx,
        title: ep.title,
        summary: result.data.summary || ep.summary,
        script: result.data.script,
        edited: 0
      })
      return
    }

    case 'character:extract': {
      const ep = payload.episodeId ? getEpisode(payload.episodeId) : listEpisodes(p.id)[0]
      const known = listCharacters(p.id)
        .map((c) => `${c.name}（${c.appearance}）`)
        .join('；')
      const drafts = await extractCharactersFrom(p, ep ?? undefined, known, signal)
      for (const d of drafts.data) {
        upsertCharacter({
          projectId: p.id,
          name: d.name,
          description: d.description,
          appearance: d.appearance
        })
      }
      return
    }

    case 'character:image': {
      const char = listCharacters(p.id).find((c) => c.id === payload.characterId)
      if (!char) throw new Error('角色不存在')
      const variants = Math.min(6, Math.max(1, Number(payload.variants ?? 1)))
      const refs = characterRefPaths(p.id, [char.id]).map((r) => r.path)
      for (let i = 0; i < variants; i++) {
        throwIfAborted(signal)
        const img = await imageForCharacter(
          p,
          char.name,
          char.appearance || char.description,
          i,
          refs,
          char.styleSource,
          signal
        )
        const asset = insertAsset({
          projectId: p.id,
          ownerKind: 'character',
          ownerId: char.id,
          kind: 'image',
          path: img.relPath,
          prompt: img.prompt,
          model: img.model,
          note: img.note,
          meta: img.meta
        })
        const fresh = listCharacters(p.id).find((c) => c.id === char.id)
        if (fresh && !fresh.refAssetId) pickCharacterImage(char.id, asset.id)
        broadcast('data:changed', p.id)
      }
      return
    }

    case 'shot:breakdown': {
      const ep = getEpisode(payload.episodeId)
      if (!ep) throw new Error('分集不存在')
      if (!ep.script.trim()) throw new Error('这一集还没有剧本，先生成或粘贴剧本')
      const lines = parseScriptLines(ep.script)
      const cast = listCharacters(p.id)
        .map((c) => `${c.name}：${c.appearance || c.description}`)
        .join('\n')

      const first = await generateStoryboard(p, ep, cast, signal)
      let drafts = first.data
      const cov = coverage(drafts, lines)
      if (cov.missing.length) {
        // the model dropped lines: ask for just those, verbatim, and splice them in
        const extra = await repairStoryboard(
          p,
          ep,
          cast,
          cov.missing.map((l) => `${l.speaker}：${l.text}`),
          signal
        )
        drafts = mergeMissing(drafts, extra.data, lines)
      }
      // the model spoke in names; the board and the providers speak in ids
      const characters = listCharacters(p.id)
      drafts = drafts.map((d) => {
        const name = (d.sceneName ?? '').trim()
        const scene = name ? upsertScene({ projectId: p.id, name }) : null
        return { ...d, cast: resolveCast(d.cast, characters), sceneId: scene?.id ?? null }
      })
      await rebuildStoryboard(p.id, ep.id, drafts, lines)
      return
    }

    case 'scene:master': {
      const scene = getScene(payload.sceneId)
      if (!scene) throw new Error('场景不存在')
      // 这个站位里实际出场的人（按该场景的镜头 cast 统计），带上他们的角色卡
      const inScene = listShotsByProject(p.id).filter((s) => s.sceneId === scene.id)
      const names = new Set(inScene.flatMap((s) => castForShot(p.id, s).map((c) => c.id)))
      const cast = listCharacters(p.id).filter((c) => names.has(c.id)).slice(0, 2)
      const img = await imageForScene(
        p,
        scene.name,
        signal,
        cast.map((c) => c.name),
        characterRefPaths(p.id, cast.map((c) => c.id)).map((r) => r.path)
      )
      const asset = insertAsset({
        projectId: p.id,
        ownerKind: 'scene',
        ownerId: scene.id,
        kind: 'image',
        path: img.relPath,
        prompt: img.prompt,
        model: img.model,
        meta: { ...img.meta, master: true }
      })
      setSceneMaster(scene.id, asset.id)
      broadcast('data:changed', p.id)
      return
    }

    case 'scene:image': {
      const scene = getScene(payload.sceneId)
      if (!scene) throw new Error('场景不存在')
      const img = await imageForScene(p, scene.name, signal)
      const asset = insertAsset({
        projectId: p.id,
        ownerKind: 'scene',
        ownerId: scene.id,
        kind: 'image',
        path: img.relPath,
        prompt: img.prompt,
        model: img.model,
        meta: img.meta
      })
      setSceneAsset(scene.id, asset.id)
      broadcast('data:changed', p.id)
      return
    }

    case 'shot:keyframe': {
      const shot = getShot(payload.shotId)
      if (!shot) throw new Error('镜头不存在')
      const used = castForShot(p.id, shot)
      const referenceLook = used.length > 0 && used.every((c) => c.styleSource === 'reference')
      const anchor = p.styleAnchorAssetId ? getAsset(p.styleAnchorAssetId) : null
      const scene = shot.sceneId ? getScene(shot.sceneId) : null
      const sceneAsset = scene?.assetId ? getAsset(scene.assetId) : null
      const masterAsset = scene?.masterAssetId ? getAsset(scene.masterAssetId) : null
      const prev = previousShot(shot)
      const prevAsset = prev?.videoAssetId ? getAsset(prev.videoAssetId) : null
      const prevFrame = prevAsset
        ? await extractLastFrame(
            absMedia(prevAsset.path),
            path.join(projectDir(p.id), 'keyframes', `_prev-${shot.id}-${Date.now()}.jpg`),
            signal
          )
        : null
      const img = await imageForKeyframe(
        p,
        shot,
        used.map((c) => ({ name: c.name, appearance: lookText(c) })),
        characterRefPaths(p.id, used.map((c) => c.id)),
        anchor ? absMedia(anchor.path) : null,
        referenceLook,
        signal,
        used.length >= 2 && masterAsset
          ? {
              name: `本场主镜「${scene?.name ?? ''}」（两人的相对站位、画面背景与构图照它来，只换景别，不要换空间）`,
              path: absMedia(masterAsset.path)
            }
          : sceneAsset
            ? { name: `本场布景「${scene?.name ?? ''}」（保持布景、光向、色调与机位一致，不要改变场地布局）`, path: absMedia(sceneAsset.path) }
            : null,
        prev
          ? { camera: prev.camera, direction: prev.direction, scene: prev.scene, continuity: shot.continuity }
          : { camera: '', direction: '', scene: '', continuity: shot.continuity },
        prevFrame
      )
      const asset = insertAsset({
        projectId: p.id,
        ownerKind: 'shot',
        ownerId: shot.id,
        kind: 'image',
        path: img.relPath,
        prompt: img.prompt,
        model: img.model,
        note: img.note,
        meta: img.meta
      })
      updateShot(shot.id, { keyframeAssetId: asset.id })
      broadcast('data:changed', p.id)
      return
    }

    case 'shot:video': {
      const shot = getShot(payload.shotId)
      if (!shot) throw new Error('镜头不存在')
      // 有首帧就文 + 图，没有就纯文生；两种情况都带上这一镜出场角色的外观与参考图
      const keyframeRel = keyframeAssetPath(p.id, shot.id)
      const used = castForShot(p.id, shot)
      const referenceLook = used.length > 0 && used.every((c) => c.styleSource === 'reference')
      const v = await videoForShot(p, shot, {
        keyframeRel,
        cast: used.map((c) => ({ name: c.name, appearance: lookText(c) })),
        refs: characterRefPaths(p.id, used.map((c) => c.id)),
        refVideos: refVideoPaths(p.id, shot.id),
        referenceLook,
        signal
      })
      const asset = insertAsset({
        projectId: p.id,
        ownerKind: 'shot-video',
        ownerId: shot.id,
        kind: 'video',
        path: v.relPath,
        prompt: v.prompt,
        model: v.via === 'omni-multipart' || v.via === 'omni-json' || v.via === 'input_reference' || v.via === 'image'
          ? `${v.model} · ${v.plan.images ? '带图' : '纯文生'}`
          : v.model,
        note: v.note,
        meta: v.meta
      })
      updateShot(shot.id, { videoAssetId: asset.id })
      broadcast('data:changed', p.id)
      return
    }

    case 'export:timeline': {
      // shots of every episode in timeline order: episode index first, then shot index
      const all = payload.episodeId ? listShots(payload.episodeId) : listShotsByProject(p.id)
      const shots = orderShots(all, listEpisodes(p.id))
      // cues and clips must describe the same timeline: a shot without a clip is
      // skipped by the concat, so it must be skipped by the subtitle clock too
      const filled = shots
        .map((s) => ({ shot: s, file: assetAbsPath(p.id, s.videoAssetId) }))
        .filter((x): x is { shot: (typeof shots)[number]; file: string } => Boolean(x.file))
      const files = filled.map((x) => x.file)
      if (!files.length) throw new Error('时间线上还没有可导出的片段')
      const out = path.join(projectDir(p.id), 'exports', `${slug(p.title)}-${Date.now()}.mp4`)

      // subtitles follow the same shots the concat does, so the cue clock and the
      // picture clock can never disagree
      const wantSubtitles = payload.subtitles !== '0'
      // 每个片段在盘上的真实长度才是时钟：借过来的旧片段可能是 3s / 5s / 7s，
      // 按分镜里写的 4s 排字幕，几句话之后就整体对不上了
      const timed = await Promise.all(
        filled.map(async (x) => ({ shot: x.shot, seconds: (await probeDuration(x.file)) ?? x.shot.duration }))
      )
      const cues = wantSubtitles ? buildCues(timed.map((t) => ({ dialogue: t.shot.dialogue, duration: t.seconds }))) : []
      const srtPath = cues.length ? out.replace(/\.mp4$/i, '.srt') : null
      if (srtPath) await fs.writeFile(srtPath, formatSrt(cues), 'utf8')

      let assPath: string | null = null
      let burned = false
      if (cues.length && (await hasSubtitleFilter())) {
        assPath = path.join(projectDir(p.id), 'exports', `_subs-${Date.now()}.ass`)
        await fs.writeFile(assPath, formatAss(cues), 'utf8')
        burned = true
      }
      try {
        await concatVideos(files, out, { signal, assPath })
      } finally {
        if (assPath) await fs.rm(assPath, { force: true })
      }

      // 台词配音：一句一条 WAV，按镜头的起点铺进去；同一句+同一音色复用旧文件
      const voices: { file: string; startSec: number; maxSec: number }[] = []
      let voiceLines = 0
      if (payload.voice !== '0') {
        const characters = listCharacters(p.id)
        const voiceOf = new Map(characters.map((c) => [c.id, c.voice || '']))
        let at = 0
        for (const item of timed) {
          const text = subtitleText(item.shot.dialogue)
          if (text) {
            const speaker = castForShot(p.id, item.shot)[0]
            const voice = (speaker && voiceOf.get(speaker.id)) || ''
            try {
              const clip = await ensureVoiceAsset(p.id, item.shot, text, voice, signal)
              voices.push({ file: absMedia(clip.path), startSec: at, maxSec: item.seconds })
              voiceLines++
            } catch (e) {
              // 一句配音失败不该让整集导不出来
              broadcast('jobs:changed', { ...job, error: null, status: 'running' })
              console.error('[voice]', (e as Error).message)
            }
          }
          at += item.seconds
        }
      }
      if (voices.length || p.bgm) {
        await muxAudio(out, voices, p.bgm ? absMedia(p.bgm) : null, signal)
      }
      insertAsset({
        projectId: p.id,
        ownerKind: 'export',
        ownerId: p.id,
        kind: 'video',
        path: relMedia(out),
        prompt: 'timeline export',
        model: 'ffmpeg'
      })
      broadcast('export:done', {
        projectId: p.id,
        path: out,
        segments: files.length,
        cues: cues.length,
        srt: srtPath,
        voiceLines,
        burned,
        // "wanted subtitles but ffmpeg has no libass" is a fact the user must see
        burnedSkipped: cues.length > 0 && !burned
      })
      return
    }

    default:
      throw new Error(`未知任务类型 ${job.type}`)
  }
}

/**
 * The characters this shot actually contains.
 *
 * A shot that was never bound (`cast === null`, older projects) still falls back
 * to reading the scene text; a shot bound to `[]` genuinely has nobody in it and
 * must not be "helped" by a guess.
 */
function castForShot(projectId: string, shot: Shot) {
  const all = listCharacters(projectId)
  if (shot.cast === null) return matchCast(shot.scene, all)
  const byId = new Map(all.map((c) => [c.id, c]))
  const bound = shot.cast.map((id) => byId.get(id)).filter((c): c is Character => Boolean(c))
  // 模型常只绑「说话的人」。画面描述里点了名的人同样在镜头里，少了她的参考图，
  // 模型就会自己发明一个（实测：女主在同一条街的镜头里换了三张脸）。
  if (!bound.length) return bound // 显式空镜，尊重它
  const named = matchCast(shot.scene, all)
  const extra = named.filter((c) => !bound.some((b) => b.id === c.id))
  return [...bound, ...extra]
}

/**
 * 一句台词的配音：同一句 + 同一音色只合成一次（存成 shot-voice 素材）。
 * 台词改了就是新的 key，自然重合成。
 */
async function ensureVoiceAsset(
  projectId: string,
  shot: Shot,
  text: string,
  voice: string,
  signal?: AbortSignal
): Promise<Asset> {
  const key = `${text}|${voice}`
  const existing = listProjectAssets(projectId)
    .filter((a) => a.ownerKind === 'shot-voice' && a.ownerId === shot.id)
    .find((a) => (a.meta as { key?: string })?.key === key)
  if (existing) return existing
  const file = path.join(projectDir(projectId), 'videos', `voice-${shot.id}-${Date.now()}.wav`)
  const out = await synthesizeVoice(text, voice, file, signal)
  return insertAsset({
    projectId,
    ownerKind: 'shot-voice',
    ownerId: shot.id,
    kind: 'audio',
    path: out.relPath,
    prompt: text,
    model: out.model,
    meta: { key, voice }
  })
}

/**
 * 角色外观文字只在「没有参考图」时才有用。
 * 有参考图的角色，文字常和角色卡打架（实测：蔺行的卡是黑卫衣，文字写「驼色大衣」，
 * 模型一半镜头听文字、一半听图），所以有图就只报名字，让图说话。
 */
function lookText(c: Character): string {
  return c.refAssetId ? '' : c.appearance || c.description
}

/** 同一集里紧挨着的上一镜：切镜的轴线与景别要靠它 */
function previousShot(shot: Shot): Shot | null {
  const all = listShots(shot.episodeId).sort((a, b) => a.idx - b.idx)
  const at = all.findIndex((s) => s.id === shot.id)
  return at > 0 ? all[at - 1] : null
}

/** reference clips attached to a shot, oldest first */
function refVideoPaths(projectId: string, shotId: string): { name: string; path: string }[] {
  return listRefVideos(shotId).map((a, i) => ({ name: `参考视频${i + 1}`, path: absMedia(a.path) }))
}

export function assetAbsPath(projectId: string, assetId: string | null): string | null {
  if (!assetId) return null
  const a = getAsset(assetId)
  return a ? absMedia(a.path) : null
}

/** where a shot sits in the script: the first line it covers */
function anchorOrder(draft: ShotDraft, lines: ScriptLine[]): number {
  const hit = lines.findIndex((l) => l.needsCoverage && draft.dialogue.includes(l.text))
  return hit < 0 ? Number.POSITIVE_INFINITY : hit
}

/**
 * Splice repair shots in at their script position. Shots that cover nothing are
 * kept where they are (relative to the shot before them) — never dropped.
 */
function mergeMissing(existing: ShotDraft[], extra: ShotDraft[], lines: ScriptLine[]): ShotDraft[] {
  const keyed = existing.map((d, i) => ({ d, key: anchorOrder(d, lines), i }))
  let last = -1
  for (const item of keyed) {
    if (!Number.isFinite(item.key)) item.key = last + 0.5
    last = item.key
  }
  const covered = new Set(
    existing.flatMap((d) => lines.filter((l) => l.needsCoverage && d.dialogue.includes(l.text)).map((l) => l.key))
  )
  const additions = extra
    .filter((d) => !existing.some((e) => e.dialogue.includes(d.dialogue) && d.dialogue))
    .map((d) => ({ d, key: anchorOrder(d, lines), i: 10000 }))
    .filter((x) => Number.isFinite(x.key))

  return [...keyed, ...additions]
    .sort((a, b) => a.key - b.key || a.i - b.i)
    .map((x) => x.d)
    .filter((d) => {
      // a repair shot that only repeats an already-covered line adds nothing
      const keys = lines.filter((l) => l.needsCoverage && d.dialogue.includes(l.text)).map((l) => l.key)
      if (!keys.length) return true
      const fresh = keys.some((k) => !covered.has(k))
      if (fresh) keys.forEach((k) => covered.add(k))
      return fresh || existing.includes(d)
    })
}

/**
 * Replace the storyboard without throwing away paid generations:
 *  - each old shot's keyframe / clip moves to **at most one** new shot (the one
 *    covering the most of the same script lines) — never duplicated,
 *  - shots of the replaced storyboard that carry nothing over are removed from
 *    the project together with their files.
 */
async function rebuildStoryboard(
  projectId: string,
  episodeId: string,
  drafts: ShotDraft[],
  lines: ScriptLine[]
): Promise<void> {
  const old = listShots(episodeId).map((s, i) => ({
    id: s.id,
    index: i,
    keys: new Set(lines.filter((l) => l.needsCoverage && s.dialogue.includes(l.text)).map((l) => l.key)),
    keyframeAssetId: s.keyframeAssetId,
    videoAssetId: s.videoAssetId,
    cast: s.cast,
    refVideoIds: listRefVideos(s.id).map((a) => a.id)
  }))
  const oldIds = new Set(old.map((s) => s.id))

  replaceShots(
    episodeId,
    projectId,
    drafts.map((d) => ({
      ...d,
      keyframeAssetId: null,
      videoAssetId: null,
      cast: d.cast ?? null,
      sceneId: d.sceneId ?? null,
      direction: d.direction ?? '',
      continuity: d.continuity ?? ''
    }))
  )

  const fresh = listShots(episodeId)
  if (old.length) {
    // best (new shot, old shot) pairs first, one old shot per new shot and vice versa
    const pairs: { n: number; o: number; hit: number; dist: number }[] = []
    fresh.forEach((shot, n) => {
      const mine = lines.filter((l) => l.needsCoverage && shot.dialogue.includes(l.text)).map((l) => l.key)
      if (!mine.length) return
      old.forEach((o) => {
        if (!o.keyframeAssetId && !o.videoAssetId && !o.refVideoIds.length && o.cast === null) return
        const hit = mine.filter((k) => o.keys.has(k)).length
        if (hit > 0) pairs.push({ n, o: o.index, hit, dist: Math.abs(n - o.index) })
      })
    })
    pairs.sort((a, b) => b.hit - a.hit || a.dist - b.dist)

    const usedNew = new Set<number>()
    const usedOld = new Set<number>()
    for (const p of pairs) {
      if (usedNew.has(p.n) || usedOld.has(p.o)) continue
      const src = old[p.o]
      const target = fresh[p.n].id
      updateShot(target, {
        keyframeAssetId: src.keyframeAssetId,
        videoAssetId: src.videoAssetId,
        // the cast was chosen for these exact lines; a new shot on the same dialogue keeps it
        ...(src.cast === null ? {} : { cast: src.cast })
      })
      // the asset must belong to its new shot, or "does this shot have a keyframe?" says no
      if (src.keyframeAssetId) reassignAssetOwner(src.keyframeAssetId, target, 'shot')
      if (src.videoAssetId) reassignAssetOwner(src.videoAssetId, target, 'shot-video')
      // user-attached reference clips travel with the shot too: they were chosen for these lines
      for (const refId of src.refVideoIds) reassignAssetOwner(refId, target, 'shot-ref')
      usedNew.add(p.n)
      usedOld.add(p.o)
    }
  }

  // the replaced storyboard's own pictures are gone with it
  const stillUsed = new Set(
    listShots(episodeId).flatMap((s) => [s.keyframeAssetId, s.videoAssetId]).filter(Boolean) as string[]
  )
  for (const asset of listProjectAssets(projectId)) {
    if (!oldIds.has(asset.ownerId)) continue
    if (asset.ownerKind !== 'shot' && asset.ownerKind !== 'shot-video' && asset.ownerKind !== 'shot-ref') continue
    if (stillUsed.has(asset.id)) continue
    deleteAsset(asset.id)
    await removeMediaFile(asset.path)
  }
}

/**
 * Reference pictures for generation: the locked one first, then any uploaded
 * references, capped at what the image providers accept in one request.
 */
function characterRefPaths(projectId: string, characterIds: string[]): { name: string; path: string }[] {
  const out: { name: string; path: string }[] = []
  for (const c of listCharacters(projectId)) {
    if (!characterIds.includes(c.id)) continue
    const images = (c.candidates ?? []).filter((a) => a.kind === 'image')
    const primary = c.refAssetId ? images.find((a) => a.id === c.refAssetId) : undefined
    // absolute: the providers hand these straight to fs / multipart
    if (primary) out.push({ name: c.name, path: absMedia(primary.path) })
    for (const up of images.filter((a) => a.source === 'upload' && a.id !== primary?.id)) {
      out.push({ name: c.name, path: absMedia(up.path) })
    }
  }
  return out.slice(0, OMNI.maxImages)
}

/** newest keyframe of a shot, for video generation */
function keyframeAssetPath(projectId: string, shotId: string): string | null {
  const assets = listProjectAssets(projectId).filter(
    (a) => a.ownerId === shotId && a.kind === 'image' && a.ownerKind === 'shot'
  )
  const newest = assets.sort((a, b) => b.createdAt - a.createdAt)[0]
  return newest ? newest.path : null
}

function slug(s: string): string {
  return s.replace(/[^\w\u4e00-\u9fa5-]/g, '').slice(0, 30) || 'project'
}

/**
 * 删掉一条任务。运行中的不允许删——worker 还在写结果，删了行会出现「没有主人的任务」。
 * 排队中的删掉等于取消（队列取不到它自然跳过）。
 */
export function deleteJobNow(id: string): boolean {
  const job = getJob(id)
  if (!job) return false
  if (job.status === 'running') throw new Error('这个任务正在运行，先停止再删除')
  deleteJob(id)
  broadcast('jobs:changed', null)
  return true
}

export function retryJob(id: string): void {
  setJobStatus(id, 'queued', null)
  kick()
}
