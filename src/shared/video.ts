/**
 * Everything about a video request that is pure decision rather than I/O.
 *
 * It lives in `shared` for the same reason `script.ts` does: the main process
 * shapes the request and the board shows what the request will look like, so
 * both sides have to agree on words like "3 张以上才算参考图". A gateways'
 * image count silently changes the *task* (1 = first frame, 2 = first+last
 * frame interpolation, 3+ = subject references) — getting that judgement wrong
 * produces a paid-for clip of the wrong kind, so it is decided in one place.
 */

export type VideoDialect = 'omni' | 'generic'
export type VideoProtocol = 'auto' | 'omni' | 'generic'
export type VideoResolution = '360p' | '720p' | '1080p' | '4k'
export type VideoTask = 'text_to_video' | 'image_to_video' | 'reference_to_video'

export const VIDEO_RESOLUTIONS: { id: VideoResolution; label: string; hint: string }[] = [
  { id: '360p', label: '360p', hint: '最便宜，试拍与抽查用' },
  { id: '720p', label: '720p', hint: '默认档，成片够用' },
  { id: '1080p', label: '1080p', hint: '更清晰，单价更高' },
  { id: '4k', label: '4k', hint: '最贵，只在定稿时用' }
]

export const VIDEO_PROTOCOLS: { id: VideoProtocol; label: string; hint: string }[] = [
  { id: 'auto', label: '自动', hint: '模型名含 omni 就按 Omni 的输入规则发' },
  { id: 'omni', label: 'Omni', hint: '多图分档 + 参考视频 + resolution' },
  { id: 'generic', label: '通用', hint: '只带一张首帧的最保守写法' }
]

/** what the Gemini Omni 1.2 gateway accepts, per the router's own limits */
export const OMNI = {
  maxImages: 6,
  maxVideos: 3,
  minSeconds: 3,
  maxSeconds: 15,
  /** two or more reference videos: the upstream only makes 3–10s */
  multiVideoMaxSeconds: 10,
  videoMaxBytes: 20 * 1024 * 1024,
  imageMimes: ['image/jpeg', 'image/png'],
  videoMimes: ['video/mp4', 'video/quicktime', 'video/webm', 'video/x-matroska']
} as const

/** `auto` sniffs the model name; the manual options exist because a name never promises a dialect */
export function resolveDialect(protocol: VideoProtocol | undefined, model: string): VideoDialect {
  if (protocol === 'omni') return 'omni'
  if (protocol === 'generic') return 'generic'
  return /omni/i.test(model) ? 'omni' : 'generic'
}

/** what the board prints on the row, so the task is never a mystery */
export function taskLabel(task: VideoTask): string {
  return task === 'reference_to_video' ? '参考图生成' : task === 'image_to_video' ? '首帧生视频' : '纯文生'
}

export interface VideoPlanInput {
  dialect: VideoDialect
  /** a keyframe for this shot exists and can be attached as the first frame */
  hasKeyframe: boolean
  /** how many character reference pictures are available */
  refCount: number
  /** how many reference clips are attached to this shot */
  refVideoCount: number
  /** the shot's own duration, before the settings cap */
  requestedDuration: number
  /** settings "单段时长上限", 0 = 不限制 */
  cap: number
}

export interface VideoPlan {
  dialect: VideoDialect
  task: VideoTask
  /** pictures actually attached (the first `images` of the ordered list) */
  images: number
  /** the keyframe is among them and encodes "first frame" */
  keyframe: boolean
  refsUsed: number
  refsDropped: number
  videos: number
  duration: number
  /** user-facing explanations of anything that was changed or left behind */
  notes: string[]
}

function clampInt(n: number, min: number, max: number): number {
  const v = Math.round(Number(n))
  if (!Number.isFinite(v)) return min
  return Math.min(max, Math.max(min, v))
}

/**
 * Decide what this shot's request will contain. Never throws: every reduction
 * is reported in `notes`, because a silent drop is how a paid clip ends up
 * with the wrong people in it.
 */
export function planVideo(input: VideoPlanInput): VideoPlan {
  const notes: string[] = []
  const requested = input.requestedDuration > 0 ? input.requestedDuration : 5
  const cap = input.cap > 0 ? input.cap : Number.POSITIVE_INFINITY
  const wanted = Math.min(requested, cap)
  if (wanted < requested) notes.push(`本镜 ${requested}s 超过单段上限，按 ${wanted}s 生成`)

  if (input.dialect === 'generic') {
    if (input.refCount) notes.push(`通用协议一次只带一张首帧，${input.refCount} 张角色参考图未发`)
    if (input.refVideoCount) notes.push(`通用协议不支持参考视频，${input.refVideoCount} 条未发`)
    return {
      dialect: 'generic',
      task: input.hasKeyframe ? 'image_to_video' : 'text_to_video',
      images: input.hasKeyframe ? 1 : 0,
      keyframe: input.hasKeyframe,
      refsUsed: 0,
      refsDropped: input.refCount,
      videos: 0,
      duration: Math.max(1, Math.round(wanted)),
      notes
    }
  }

  const videos = Math.min(input.refVideoCount, OMNI.maxVideos)
  if (videos < input.refVideoCount) notes.push(`参考视频最多 ${OMNI.maxVideos} 条，本次发 ${videos} 条`)

  const durationMax = videos >= 2 ? OMNI.multiVideoMaxSeconds : OMNI.maxSeconds
  const duration = clampInt(wanted, OMNI.minSeconds, durationMax)
  if (duration !== Math.round(wanted)) {
    notes.push(`时长夹到 ${duration}s（omni 只做 ${OMNI.minSeconds}–${durationMax}s）`)
  }

  // the keyframe keeps slot one, so it can never be squeezed out by references
  const refSlots = OMNI.maxImages - (input.hasKeyframe ? 1 : 0)
  const refs = Math.max(0, Math.min(input.refCount, refSlots))
  const dropped = input.refCount - refs
  if (dropped > 0) notes.push(`参考图最多 ${OMNI.maxImages} 张，${dropped} 张未发`)
  const total = (input.hasKeyframe ? 1 : 0) + refs

  if (videos > 0) {
    // the task is reference_to_video regardless, so pictures are plain references
    return {
      dialect: 'omni',
      task: 'reference_to_video',
      images: total,
      keyframe: input.hasKeyframe,
      refsUsed: refs,
      refsDropped: dropped,
      videos,
      duration,
      notes
    }
  }

  // 3+ pictures are subject references; below that the router would read them as
  // a first frame (1) or first+last frame interpolation (2) — different task, wrong clip.
  if (total >= 3) {
    return {
      dialect: 'omni',
      task: 'reference_to_video',
      images: total,
      keyframe: input.hasKeyframe,
      refsUsed: refs,
      refsDropped: dropped,
      videos: 0,
      duration,
      notes
    }
  }

  if (input.hasKeyframe) {
    if (input.refCount > 0) {
      notes.push(`参考图未发：omni 只把 3 张以上当参考图（本次凑到 ${total} 张），改发首帧`)
    }
    return {
      dialect: 'omni',
      task: 'image_to_video',
      images: 1,
      keyframe: true,
      refsUsed: 0,
      refsDropped: input.refCount,
      videos: 0,
      duration,
      notes
    }
  }

  if (input.refCount > 0) {
    notes.push(`参考图未发：omni 只把 3 张以上当参考图（本次 ${input.refCount} 张），改纯文生`)
  }
  return {
    dialect: 'omni',
    task: 'text_to_video',
    images: 0,
    keyframe: false,
    refsUsed: 0,
    refsDropped: input.refCount,
    videos: 0,
    duration,
    notes
  }
}

/**
 * Timeline order across episodes. `shot.idx` is only unique *inside* an
 * episode, so sorting by it alone interleaves episodes — and the preview and
 * the export used to disagree about which order they meant.
 */
export function orderShots<T extends { episodeId: string; idx: number; createdAt?: number }>(
  shots: T[],
  episodes: { id: string; idx: number }[]
): T[] {
  const episodeOrder = new Map(episodes.map((e) => [e.id, e.idx]))
  return [...shots].sort(
    (a, b) =>
      (episodeOrder.get(a.episodeId) ?? Number.MAX_SAFE_INTEGER) -
        (episodeOrder.get(b.episodeId) ?? Number.MAX_SAFE_INTEGER) ||
      a.idx - b.idx ||
      (a.createdAt ?? 0) - (b.createdAt ?? 0)
  )
}

/**
 * Which characters a shot actually contains. Longest name first, and each match
 * is masked out, so "林深" cannot both match and drag in "林", and a character
 * whose name is merely a substring of a present one stays out.
 */
export function matchCast<T extends { name: string }>(scene: string, characters: T[]): T[] {
  const byName = [...characters].filter((c) => c.name).sort((a, b) => b.name.length - a.name.length)
  let rest = scene
  const hit = new Set<string>()
  for (const c of byName) {
    if (hit.has(c.name)) continue
    const at = rest.indexOf(c.name)
    if (at < 0) continue
    hit.add(c.name)
    rest = rest.slice(0, at) + '\u0000'.repeat(c.name.length) + rest.slice(at + c.name.length)
  }
  return characters.filter((c) => hit.has(c.name))
}

/**
 * "第1张是本镜首帧，第2–4张都是林深" — three pictures of the same character are
 * one instruction, not three, and a repeated label reads like a contradiction
 * to the model.
 */
export function labelRefs(names: string[]): string {
  const parts: string[] = []
  let i = 0
  while (i < names.length) {
    let j = i
    while (j + 1 < names.length && names[j + 1] === names[i]) j++
    const at = j > i ? `第${i + 1}–${j + 1}张都是` : `第${i + 1}张是`
    parts.push(`${at}${names[i]}`)
    i = j + 1
  }
  return parts.join('，')
}

/**
 * Map the names a model returned onto real characters.
 *
 * Returns `null` when any name could not be recognised: that means "we do not
 * know", which falls back to guessing from the scene text, rather than `[]`
 * which would claim the shot has nobody in it.
 */
export function resolveCast<T extends { id: string; name: string }>(
  names: string[] | null | undefined,
  characters: T[]
): string[] | null {
  // "the model said nothing" and "the model said nobody" are different answers:
  // the first is unknown (guess from the text), the second is a real empty shot.
  if (names === null || names === undefined) return null
  const wanted = names.map((n) => String(n ?? '').trim()).filter(Boolean)
  if (!wanted.length) return []
  const ids: string[] = []
  for (const name of wanted) {
    const exact = characters.find((c) => c.name === name)
    // "林深（男主）" / "男主林深" — only when both strings are long enough that a
    // substring match cannot be accidental ("林" inside "林深")
    const loose =
      exact ??
      characters.find(
        (c) =>
          Math.min(name.length, c.name.length) >= 2 && (name.includes(c.name) || c.name.includes(name))
      )
    if (!loose) return null
    if (!ids.includes(loose.id)) ids.push(loose.id)
  }
  return ids.length ? ids : null
}
