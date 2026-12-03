import fs from 'node:fs/promises'
import fsSync from 'node:fs'
import path from 'node:path'
import { getKey } from './keychain'
import {
  absMedia,
  Canceled,
  ffmpegPipe,
  downloadTo,
  saveImageBytes,
  ensureProjectDirs,
  kenBurnsVideo,
  projectDir,
  relMedia,
  svgToPng,
  throwIfAborted,
  webSafeImage
} from './media'
import { readSetting, writeSetting } from './db'
import type {
  CharacterDraft,
  GatewayModel,
  ModelRole,
  Episode,
  EpisodeScript,
  Project,
  ScriptOutline,
  Shot,
  ShotDraft,
  StyleId
} from '../shared/types'
import { DEFAULT_VOICE } from '../shared/voice'
import { subtitleText } from '../shared/subtitle'
import {
  labelRefs,
  planVideo,
  resolveDialect,
  type VideoPlan,
  type VideoProtocol,
  type VideoResolution
} from '../shared/video'

/* ------------------------------------------------------------------ config */

export type Mode = 'mock' | 'api'

export interface LlmConfig {
  mode: Mode
  baseUrl: string
  model: string
  key: string | null
}
export interface ImageConfig {
  mode: Mode
  baseUrl: string
  model: string
  key: string | null
}
export interface TtsConfig {
  mode: 'mock' | 'api'
  baseUrl: string
  model: string
  voice: string
  key: string | null
}

export interface VideoConfig {
  mode: 'mock' | 'http'
  url: string
  model: string
  maxDuration: number
  protocol: VideoProtocol
  resolution: VideoResolution
  key: string | null
}

/** Each provider owns its own mode: the three can be mixed freely. */
export interface RawSettings {
  llm: { mode: Mode; baseUrl: string; model: string }
  image: { mode: Mode; baseUrl: string; model: string }
  tts: { mode: 'mock' | 'api'; baseUrl: string; model: string; voice: string }
  video: {
    mode: 'mock' | 'http'
    url: string
    model: string
    maxDuration: number
    protocol: VideoProtocol
    resolution: VideoResolution
    }
}

const DEFAULTS: RawSettings = {
  llm: { mode: 'mock', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini' },
  image: { mode: 'mock', baseUrl: 'https://api.openai.com/v1', model: 'gpt-image-1' },
  tts: { mode: 'mock', baseUrl: 'https://api.openai.com/v1', model: 'gemini-3.8-flash-tts', voice: DEFAULT_VOICE },
  video: {
    mode: 'mock',
    url: '',
    model: '',
    maxDuration: 10,
    protocol: 'auto',
    resolution: '720p'
  }
}

/**
 * 只取认识的字段：老版本存过的单价之类的东西不能顺着 spread 漂到界面和接口里。
 */
export function readSettings(): RawSettings {
  const stored = {
    llm: readSetting<Partial<RawSettings['llm']>>('llm', {}),
    image: readSetting<Partial<RawSettings['image']>>('image', {}),
    tts: readSetting<Partial<RawSettings['tts']>>('tts', {}),
    video: readSetting<Partial<RawSettings['video']>>('video', {})
  }
  return {
    llm: {
      mode: stored.llm.mode ?? DEFAULTS.llm.mode,
      baseUrl: stored.llm.baseUrl ?? DEFAULTS.llm.baseUrl,
      model: stored.llm.model ?? DEFAULTS.llm.model
    },
    image: {
      mode: stored.image.mode ?? DEFAULTS.image.mode,
      baseUrl: stored.image.baseUrl ?? DEFAULTS.image.baseUrl,
      model: stored.image.model ?? DEFAULTS.image.model
    },
    tts: {
      mode: stored.tts.mode ?? DEFAULTS.tts.mode,
      baseUrl: stored.tts.baseUrl ?? DEFAULTS.tts.baseUrl,
      model: stored.tts.model ?? DEFAULTS.tts.model,
      voice: stored.tts.voice ?? DEFAULTS.tts.voice
    },
    video: {
      mode: stored.video.mode ?? DEFAULTS.video.mode,
      url: stored.video.url ?? DEFAULTS.video.url,
      model: stored.video.model ?? DEFAULTS.video.model,
      maxDuration: stored.video.maxDuration ?? DEFAULTS.video.maxDuration,
      protocol: stored.video.protocol ?? DEFAULTS.video.protocol,
      resolution: stored.video.resolution ?? DEFAULTS.video.resolution
    }
  }
}

export function saveSettings(patch: Partial<RawSettings>): RawSettings {
  const cur = readSettings()
  const next: RawSettings = {
    llm: { ...cur.llm, ...(patch.llm ?? {}) },
    image: { ...cur.image, ...(patch.image ?? {}) },
    tts: { ...cur.tts, ...(patch.tts ?? {}) },
    video: { ...cur.video, ...(patch.video ?? {}) }
  }
  writeSetting('llm', next.llm)
  writeSetting('image', next.image)
  writeSetting('tts', next.tts)
  writeSetting('video', next.video)
  return next
}

/**
 * Settings written by the single-global-Mock build: one boolean drove all three
 * providers and the adapter names lived under `adapter`. Fold that into the
 * per-provider shape once, so an existing install keeps working.
 */
export function migrateSettings(): void {
  const legacyMock = readSetting<boolean | null>('mock', null)
  const legacyImage = readSetting<Record<string, unknown> | null>('image', null)
  const legacyVideo = readSetting<Record<string, unknown> | null>('video', null)
  if (legacyMock === null) return

  const cur = readSettings()
  // rebuild clean rows: the legacy `adapter` keys must not linger inside them
  writeSetting('llm', { mode: legacyMock ? 'mock' : 'api', baseUrl: cur.llm.baseUrl, model: cur.llm.model })
  writeSetting('image', {
    mode: (legacyImage?.adapter as string) === 'openai' || !legacyMock ? 'api' : 'mock',
    baseUrl: cur.image.baseUrl,
    model: cur.image.model
  })
  writeSetting('video', {
    mode: (legacyVideo?.adapter as string) === 'http' ? 'http' : 'mock',
    url: typeof legacyVideo?.url === 'string' ? legacyVideo.url : cur.video.url,
    model: cur.video.model,
    maxDuration: cur.video.maxDuration
  })
  writeSetting('mock', null)
}

async function configs() {
  const s = readSettings()
  const llm: LlmConfig = { ...s.llm, key: await getKey('llm') }
  const tts: TtsConfig = { ...s.tts, key: await getKey('tts') }
  const image: ImageConfig = { ...s.image, key: await getKey('image') }
  const video: VideoConfig = { ...s.video, key: await getKey('video') }
  return { s, llm, image, video, tts }
}

/**
 * 一句台词合成一条 WAV。网关（yydsrouter）把 /v1/audio/speech 翻成 Gemini 的
 * generateContent + responseModalities:["AUDIO"]，**只回 wav**，这里直接落盘不转码。
 */
export async function synthesizeVoice(
  text: string,
  voice: string,
  outFile: string,
  signal?: AbortSignal
): Promise<{ relPath: string; model: string }> {
  const { tts } = await configs()
  await fs.mkdir(path.dirname(outFile), { recursive: true })
  if (tts.mode === 'mock' || !tts.key) {
    // 离线：按 4.5 字/秒生成一段等长静音，链路照样能跑通
    const seconds = Math.max(0.8, text.length / 4.5)
    await ffmpegPipe(['-f', 'lavfi', '-i', 'anullsrc=r=24000:cl=mono', '-t', seconds.toFixed(2), '-c:a', 'pcm_s16le', outFile], signal)
    return { relPath: relMedia(outFile), model: 'mock-tts' }
  }
  const url = tts.baseUrl.replace(/\/$/, '') + '/audio/speech'
  const res = await fetchT(
    url,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${tts.key}` },
      body: JSON.stringify({ model: tts.model, input: text, voice, response_format: 'wav' })
    },
    TIMEOUT.tts,
    '配音请求',
    signal
  )
  if (!res.ok) {
    const detail = (await res.text().catch(() => '')).slice(0, 200)
    throw new Error(`配音模型返回 ${res.status}：${detail}`)
  }
  const buf = Buffer.from(await res.arrayBuffer())
  if (buf.length < 200) throw new Error('配音模型没有返回音频')
  await fs.writeFile(outFile, buf)
  return { relPath: relMedia(outFile), model: tts.model }
}

/* --------------------------------------------------------------- styles */

export const STYLES: { id: StyleId; label: string; hint: string; look: string }[] = [
  {
    id: 'real',
    label: '写实',
    hint: '电影感实拍，皮肤质感真实，冷调偏青',
    look: 'photorealistic cinematic still, 35mm, shallow depth of field, cool teal shadows, natural skin texture'
  },
  {
    id: 'anime',
    label: '动漫',
    hint: '国漫厚涂，饱和度更高，线条干净',
    look: 'modern chinese animation style, thick painterly shading, clean linework, saturated palette, cel shading'
  },
  {
    id: 'film',
    label: '胶片',
    hint: '16mm 颗粒，暖黄高光，低对比',
    look: '16mm film grain, warm amber highlights, lifted blacks, halation, analog low contrast'
  }
]

function look(style: StyleId): string {
  return STYLES.find((s) => s.id === style)?.look ?? STYLES[0].look
}

/* ----------------------------------------------------------- gateway probe */

function roleOfModel(m: {
  model_name?: string
  tags?: string
  output_modalities?: string[]
  supported_endpoint_types?: string[]
}): ModelRole {
  const tags = String(m.tags ?? '')
  const out = m.output_modalities ?? []
  const id = String(m.model_name ?? '')
  if (tags.includes('视频') || out.includes('video') || /omni|veo|video/i.test(id)) return 'video'
  if (tags.includes('图像') || out.includes('image') || /(^|-)image$/i.test(id)) return 'image'
  if (tags.includes('语音') || tags.includes('音频') || /-tts$/i.test(id)) return 'tts'
  return 'llm'
}

const ROLE_DEFAULT = [
  { role: 'llm' as const, prefer: [/gemini-3\.8-flash$/, /gemini/, /gpt/] },
  { role: 'image' as const, prefer: [/flash-lite-image$/, /image/, /gemini/] },
  { role: 'video' as const, prefer: [/omni/, /video/] },
  { role: 'tts' as const, prefer: [/lite-tts$/, /tts/] }
]

function pickDefault(role: ModelRole, models: GatewayModel[]): string {
  const pool = models.filter((m) => m.role === role)
  if (!pool.length) return ''
  const rule = ROLE_DEFAULT.find((r) => r.role === role)
  for (const re of rule?.prefer ?? []) {
    const hit = pool.find((m) => re.test(m.id))
    if (hit) return hit.id
  }
  return pool[0].id
}

/**
 * 探测一个 OpenAI 兼容网关：
 *  - `GET {base}/models`（带 Key）：确认这把 Key 能用、并能列出实际可用的模型
 *  - `GET {site}/api/pricing`（公开）：拿到 tags / 描述 / 输出模态 —— 角色分类真正靠它，
 *    因为 `/v1/models` 的模态元数据会把视频和 TTS 都报成 text
 * 两个都拿不到就直接报错，让用户手填。
 */
export async function probeGateway(
  baseUrl: string,
  key: string
): Promise<{ site: string; models: GatewayModel[]; warning?: string }> {
  const base = baseUrl.replace(/\/$/, '')
  const listModels = () =>
    fetchT(`${base}/models`, { headers: key ? { authorization: `Bearer ${key}` } : {} }, 20_000, '网关模型清单')
  let modelsRes: Response
  try {
    modelsRes = await listModels()
  } catch (e) {
    // 网络类抖动（DNS / 连接被重置）重试一次："fetch failed" 不值得我们直接判死
    if (!/ECONNRESET|ETIMEDOUT|EAI_AGAIN|ENOTFOUND|ECONNREFUSED|fetch failed/i.test((e as Error).message)) throw e
    await new Promise((r) => setTimeout(r, 900))
    modelsRes = await listModels()
  }
  if (!modelsRes.ok) {
    throw new Error(`网关返回 ${modelsRes.status}：Key 可能不对，或这个地址不是 OpenAI 兼容入口（应该以 /v1 结尾）`)
  }
  const listed = ((await modelsRes.json()) as { data?: { id: string }[] }).data ?? []
  const available = new Set(listed.map((m) => m.id))

  // 站点与控制面常常不同域：api.example.com 的价目表在 example.com 上
  const origin = new URL(base).origin
  const origins = [...new Set([origin, origin.replace('://api.', '://')])]
  let meta: Record<string, { tags?: string; description?: string; output_modalities?: string[] }> = {}
  let warning: string | undefined
  let priceRes: Response | null = null
  for (const o of origins) {
    const res = await fetchT(`${o}/api/pricing`, {}, 20_000, '网关价目表').catch(() => null)
    if (res?.ok) {
      priceRes = res
      break
    }
    if (res && !warning) warning = `价目表返回 ${res.status}，只能按模型名推断角色`
  }
  {
    if (priceRes) {
      const body = (await priceRes.json()) as {
        data?: { model_name?: string; tags?: string; description?: string; output_modalities?: string[] }[]
      }
      for (const m of body.data ?? []) if (m.model_name) meta[m.model_name] = m
      warning = undefined
    }
  }

  const models: GatewayModel[] = listed.map(({ id }) => {
    const m = meta[id]
    return {
      id,
      role: roleOfModel({ model_name: id, tags: m?.tags, output_modalities: m?.output_modalities }),
      tags: m?.tags ?? '',
      description: m?.description ?? ''
    }
  })
  // 只有价目表里有、但当前 Key 用不了的模型不算
  const usable = models.filter((m) => !available.size || available.has(m.id))
  if (!usable.length) throw new Error('这个网关没有返回任何可用模型')
  return { site: origin, models: usable, warning }
}

export function suggestRoles(models: GatewayModel[]): Record<ModelRole, string> {
  return {
    llm: pickDefault('llm', models),
    image: pickDefault('image', models),
    video: pickDefault('video', models),
    tts: pickDefault('tts', models)
  }
}

/* ------------------------------------------------------------ http plumbing */

const TIMEOUT = {
  llm: 180_000,
  image: 300_000,
  videoSubmit: 120_000,
  videoPoll: 30_000,
  download: 300_000,
  tts: 120_000
}

/**
 * fetch with a hard deadline. Without one, a hung provider keeps its job in
 * `running` forever and — because the queue is serial — blocks everything behind it.
 */
async function fetchT(
  url: string,
  init: RequestInit,
  ms: number,
  label: string,
  signal?: AbortSignal
): Promise<Response> {
  const timeout = AbortSignal.timeout(ms)
  try {
    return await fetch(url, { ...init, signal: signal ? AbortSignal.any([timeout, signal]) : timeout })
  } catch (e) {
    const name = (e as Error)?.name
    if (signal?.aborted) throw new Canceled()
    if (name === 'TimeoutError' || name === 'AbortError') {
      throw new Error(`${label}超时（${Math.round(ms / 1000)} 秒没有响应）：${url}`)
    }
    // Node 的 fetch 只会说 "fetch failed"，真正的原因在 e.cause 里
    const cause = (e as { cause?: { code?: string; message?: string } }).cause
    const detail = cause?.code || cause?.message
    throw new Error(`${label}失败：${detail ? `${detail}（${url}）` : `${(e as Error)?.message ?? String(e)}（${url}）`}`)
  }
}

/* ------------------------------------------------------------ llm plumbing */

function stripJson(text: string): unknown {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/)
  const body = fenced ? fenced[1] : text
  const start = body.search(/[[{]/)
  if (start < 0) throw new Error('模型没有返回 JSON')
  const open = body[start]
  const close = open === '{' ? '}' : ']'
  const end = body.lastIndexOf(close)
  const slice = body.slice(start, end + 1)
  return JSON.parse(slice)
}

export interface ChatReply {
  content: string
}

async function chat(
  cfg: LlmConfig,
  system: string,
  user: string,
  signal?: AbortSignal
): Promise<ChatReply> {
  if (!cfg.key) throw new Error('没有配置语言模型的 API Key（设置 → 语言模型）')
  const url = cfg.baseUrl.replace(/\/$/, '') + '/chat/completions'
  const body = (json: boolean) => ({
    model: cfg.model,
    temperature: 0.8,
    messages: [
      { role: 'system', content: system },
      { role: 'user', content: user }
    ],
    ...(json ? { response_format: { type: 'json_object' } } : {})
  })
  const call = async (json: boolean) => {
    const res = await fetchT(
      url,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${cfg.key}` },
        body: JSON.stringify(body(json))
      },
      TIMEOUT.llm,
      '语言模型请求',
      signal
    )
    if (!res.ok) {
      const text = await res.text().catch(() => '')
      return { ok: false as const, status: res.status, text }
    }
    return {
      ok: true as const,
      data: (await res.json()) as {
        choices: { message: { content: string } }[]
        usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number }
      }
    }
  }
  let r = await call(true)
  if (!r.ok && r.status >= 400 && r.status < 500) r = await call(false)
  if (!r.ok) throw new Error(`语言模型返回 ${r.status}：${r.text.slice(0, 180)}`)
  const content = r.data.choices?.[0]?.message?.content?.trim()
  if (!content) throw new Error('语言模型返回为空')
  return { content }
}

/* ----------------------------------------------------------------- prompts */

const SYS_OUTLINE = `你是资深竖屏短剧编剧。只输出 JSON，不要任何解释。语言：简体中文。`

function outlinePrompt(p: Project): string {
  return `题材/一句话创意：${p.logline}
画风：${STYLES.find((s) => s.id === p.style)?.label}
集数：${p.episodeCount}，单集时长：${p.secondsPerEpisode} 秒

请输出分集大纲，严格使用这个 JSON 结构：
{"episodes":[{"title":"分集标题（6 字以内）","summary":"这一集的剧情（60-90 字，含钩子与反转）"}]}
要求：每集结尾留钩子；人物关系在第 2 集内交代清楚；第 ${p.episodeCount} 集收在大反转上。`
}

function guidanceBlock(p: Project, ep: Episode): string {
  const project = (p.guidance ?? '').trim()
  const episode = (ep.guidance ?? '').trim()
  if (!project && !episode) return ''
  return [
    project ? `【全剧要求】${project}` : '',
    episode ? `【本集要求】${episode}` : '',
    '以上要求优先于前面的默认约定，但不要改变输出的 JSON 结构。'
  ]
    .filter(Boolean)
    .join('\n')
}

function episodePrompt(p: Project, ep: Episode, outline: string): string {
  return `题材：${p.logline}
画风：${STYLES.find((s) => s.id === p.style)?.label}
第 ${ep.idx} 集：${ep.title}
本集概要：${ep.summary || outline}
单集时长：${p.secondsPerEpisode} 秒

写这一集的完整剧本与出场人物，严格使用这个 JSON 结构：
{"title":"集标题","summary":"本集一句话","characters":[{"name":"角色名","description":"身份与性格（20 字内）","appearance":"可直接用于生图的外观提示词，中文，含年龄/发型/服装/气质（40 字内）"}],"script":"剧本正文"}
剧本正文用这种格式：
【场景】地点 · 时间 · 天气
  动作行：不带角色名冒号，写清谁做了什么动作、走到哪里、看向谁（每一拍至少一行）
角色名：（动作/情绪）台词

**每场戏都要有动作行**：分镜只能在动作上切。只写「A说、B说」的剧本，分镜只能给两张对着说话的脸，切起来必然接不上。写清：谁先动、动到哪、对方的反应是什么（点头/别开眼/退半步）。
要求：4-8 个场景；台词口语化、短促；结尾留钩子。
剧本正文里**不要写镜头编号、时长、景别或运镜**——那是分镜的活，写进来会污染剧本，也会让分镜把它当成台词之外的内容。

${guidanceBlock(p, ep)}`.trim()
}

const SYS_REWRITE = `你是专业竖屏短剧编剧，擅长把小说或大纲改编成可直接拍摄的短剧剧本。只输出 JSON，不要任何解释。`

function rewritePrompt(p: Project, ep: Episode, raw: string): string {
  return `题材/一句话创意：${p.logline}
画风：${STYLES.find((s) => s.id === p.style)?.label}
第 ${ep.idx} 集：${ep.title}
本集概要：${ep.summary}
单集时长：${p.secondsPerEpisode} 秒

下面是原始素材（小说章节 / 大纲 / 梗概）。请把它改编成这一集的剧本，严格输出这个 JSON：
{"summary":"本集一句话","script":"剧本正文"}

剧本正文必须完全使用这个结构，一个字都不能改（分镜的逐句保真依赖它）：
【场景】地点 · 时间 · 天气
角色名：（动作/情绪）台词

要求：
- 4-8 个场景，总时长接近 ${p.secondsPerEpisode} 秒
- 一句台词一行，不要把两个角色的台词合进一行；没有台词的纯动作行不写角色名冒号
- 台词口语化、短促；保留原作的人物与关键情节，不要写旁白式解说
- 结尾留钩子

${guidanceBlock(p, ep)}

原始素材：
${raw.slice(0, 6000)}`.trim()
}

/** offline: chop the source into scenes so the whole chain can still be exercised */
function mockRewrite(p: Project, ep: Episode, raw: string): { script: string; summary: string } {
  const text = raw.replace(/\s+/g, ' ').trim()
  const per = Math.max(120, Math.ceil(text.length / Math.min(6, Math.max(2, Math.round(p.secondsPerEpisode / 12)))))
  const chunks: string[] = []
  for (let i = 0; i < text.length && chunks.length < 8; i += per) chunks.push(text.slice(i, i + per))
  const script = (chunks.length ? chunks : ['（原文为空）'])
    .map((chunk, i) => `【场景】原文第 ${i + 1} 段 · 夜 · 雨\n旁白：${chunk.slice(0, 60)}`)
    .join('\n\n')
  return { script, summary: ep.summary || text.slice(0, 40) }
}

export async function rewriteScript(
  p: Project,
  ep: Episode,
  raw: string,
  signal?: AbortSignal
): Promise<Gen<{ script: string; summary: string }>> {
  const { llm } = await configs()
  if (llm.mode === 'mock' || !llm.key) return { data: mockRewrite(p, ep, raw) }
  const reply = await chat(llm, SYS_REWRITE, rewritePrompt(p, ep, raw), signal)
  const data = stripJson(reply.content) as { script?: string; summary?: string }
  const script = String(data.script ?? '').trim()
  if (!script) throw new Error('模型没有返回剧本正文')
  return { data: { script, summary: String(data.summary ?? ep.summary ?? '').slice(0, 400) } }
}

function characterPrompt(p: Project, script: string, names: string): string {
  return `项目创意：${p.logline}
以下是剧本片段：
${script.slice(0, 2400)}

已知角色：${names || '（未提供）'}
请提取/补全主要出场角色（最多 6 个），严格输出 JSON：
{"characters":[{"name":"角色名","description":"身份与性格（20 字内）","appearance":"可直接用于生图的外观提示词，中文，含年龄/发型/服装/气质（40 字内）"}]}
外观提示词必须在不同镜头间保持稳定：写静态特征（年龄、发型、脸型、服装），不要写表情和动作。`
}

const SYS_STORYBOARD = `你是竖屏短剧的分镜师。只输出 JSON，不要任何解释。你没拍过别的版本，只忠于下面这份剧本。`

function storyboardPrompt(p: Project, ep: Episode, chars: string): string {
  return `画风：${STYLES.find((s) => s.id === p.style)?.label}
本集剧本（逐行照做，不得改写、不得合并、不得删减，场景顺序不得调换）：
${ep.script.slice(0, 4000)}

出场角色外观（镜头里的人物外观只能来自这里，不要自己编身高、服装、发型）：
${chars || '（无）'}

请把剧本拆成分镜，严格输出 JSON：
{"shots":[{"scene_name":"本镜的**站位**（不是地点）：地点 + 具体位置，例「公寓门外·台阶上」「公寓门外·街边」。同一个人物在门口和在街边算两个不同场景","scene":"这一镜画面：景别 + 一个人物动作 + 环境（20-40 字；只写一个动作，不要在一镜里换地点或换动作）","camera":"机位与景别（10 字内，例：中景平视 / 近景过肩 / 特写，**不要写推拉摇移**）","direction":"人物在画面里的站位与朝向（15 字内，例：蔺行在左·乔艺在右·对视 / 乔艺单人朝右）","continuity":"这一镜从上一镜的什么接过来（15 字内，例：接他递出的机票 / 接她抬手的动作；第一镜写「开场」）","dialogue":"这一镜要说的台词，没有台词就填空字符串","duration":3,"cast":["这一镜出场的角色名"]}]}

硬性要求：
1. 剧本里每一句台词（含配角、画外音）都必须原样出现在某一镜的 dialogue 里，一个字都不许改、不许省、不许把不同角色的台词合并进同一镜的 dialogue。
2. 一句台词可以单独成镜，也可以和一镜的画面配合，但它的文字不能变形。
3. 只有动作、没有台词的剧本行，也要有对应的画面。
4. 全部台词覆盖完为止，镜头数不受限制。
5. **每镜 2–4 秒**（默认 3 秒）：这是短剧的剪辑密度，一集 60–90 秒要有 20–30 个镜头，不要靠拉长镜头凑时长。
6. **一个镜头只做一件事**：一镜里不要出现「先…再…」，也不要换地点、换服装、换机位；动作演不完就再拆一镜。
7. **camera 只写机位与景别**（中景平视 / 近景过肩 / 手部特写 / 大俯拍全景），不要写「推、拉、摇、移、跟拍」——运镜交给剪辑，镜头内运动会让每一镜都像另一个片场。
8. **每句台词至少两镜**：说话人一镜 + **听者的反应镜一镜**（反应镜要写清他看向谁、什么表情），两人同框的谈话镜每场不超过 2 个。没有反应镜的对话像两张独立肖像，切起来接不上。
8b. **动作要有接点**：continuity 必须写，而且下一镜的画面要从这个动作继续（他递出去 → 她的手接不接 → 他的表情）；不要每镜都让人物重新摆一次姿势。
8c. **场景按「明显不同的位置」拆**：同一地点里走到另一个位置（门口 ↔ 街边 ↔ 车边 ↔ 电梯口）才算新场景；**同一个门口 / 同一条走廊不要拆成「门框内侧」「门槛旁」这种子站位**——拆太细会让每个站位各有一张布景图，空间反而更碎。
8d. **插入镜不绑人物**：手部特写、手机屏幕、道具特写这类画面里没有人脸的镜头，cast 传空数组。
8e. **画面描述里不要写服装、发色、配饰**（「驼色大衣的蔺行」「银发的白熠」都不要写）——服装与长相的唯一来源是角色卡，写进画面会和角色卡打架，同一个人在不同镜头就会换装。只写动作、表情、景别、环境。
9. 同一场景内的镜头保持同一侧轴线与同一光源方向；景别要有递进（远 → 中 → 近）。
9b. **direction 必须写**，而且同场景相邻两镜**不要左右翻转**：A 一直在画面左侧、B 一直在右侧（正反打时允许交换，但要写清楚「反打」）。
10. **有台词的镜头，时长按台词定**：时长 ≥ 台词字数 ÷ 4.5 秒 + 0.5 秒（向上取整，最少 2 秒）。念不完的台词宁可让镜头长一点，也不要让人在 3 秒里说完 5 秒的话。
11. cast 只能填上面「出场角色外观」里出现过的角色名，按出场顺序写；谁在画面里就写谁（说台词的一定要有，只出现不出声的也要有）；纯环境空镜传空数组 []，不要新编角色。

${guidanceBlock(p, ep)}`.trim()
}

/** second pass: only the lines the first attempt dropped, kept verbatim */
function storyboardRepairPrompt(p: Project, ep: Episode, chars: string, missing: string[]): string {
  return `画风：${STYLES.find((s) => s.id === p.style)?.label}
出场角色外观（不得自己编身高、服装、发型）：
${chars || '（无）'}

上一版分镜漏掉了下面这些剧本台词。请只为它们补出镜头，严格输出 JSON：
{"shots":[{"scene":"景别 + 动作 + 环境","camera":"镜头语言（15 字内）","dialogue":"原样照抄的台词","duration":5,"cast":["这一镜出场的角色名"]}]}

漏掉的台词（每一条都必须出现在某一镜的 dialogue 里，原样，不改写）：
${missing.map((m, i) => `${i + 1}. ${m}`).join('\n')}

要求：每镜 3-8 秒；不要新编人物外观；不要加入剧本里没有的情节。`
}

/* ------------------------------------------------------------------- mock */

const BEATS = [
  '一桩旧事的证据意外落到主角手里',
  '对手抢先一步，主角被逼到墙角',
  '看似最亲近的人露出口风',
  '主角将计就计反手一击',
  '两条线索在同一地点对上',
  '有人为了保住秘密付出代价',
  '真相被当众撕开一角',
  '所有人都以为结束了，但并没有'
]

const NAMES = [
  ['林深', '32 岁，前刑警，短发，深灰风衣，眼神冷'],
  ['苏晚', '28 岁，制片人，长直黑发，米色西装，精致疏离'],
  ['陈默', '40 岁，律师，寸头，圆框眼镜，藏青三件套'],
  ['周野', '25 岁，实习生，乱发，连帽卫衣，紧绷'],
  ['罗敏', '35 岁，主编，齐肩卷发，红唇，黑色高领'],
  ['高成', '45 岁，投资人，微胖，亚麻衬衫，笑不及眼底']
]

function mockOutline(p: Project): ScriptOutline {
  const n = Math.max(1, p.episodeCount)
  return {
    episodes: Array.from({ length: n }, (_, i) => ({
      title: BEATS[i % BEATS.length].slice(0, 6).replace(/^[一二三四五六七八]/, '第一'),
      summary: `围绕「${p.logline.slice(0, 24)}」的第 ${i + 1} 集：${BEATS[i % BEATS.length]}。主角在 ${3 + (i % 4)} 分钟内必须做出选择，代价开始显现。`
    }))
  }
}

function mockEpisode(p: Project, ep: Episode): EpisodeScript {
  const cast = NAMES.slice(0, 3 + (ep.idx % 3))
  const places = ['走廊尽头 · 夜 · 雨', '剪辑室 · 深夜 · 灯灭了一半', '地下车库 · 凌晨 · 潮气', '天台 · 清晨 · 起雾']
  const lines = [
    `（盯着屏幕，手停在鼠标上）你确定这段不能见光？`,
    `（背对镜头）见光的不是这段，是你。`,
    `（把文件推过去）签了它，明天你就当没来过。`,
    `（笑了一下）我等的就是这句话。`
  ]
  const scenes = Array.from({ length: 4 + (ep.idx % 3) }, (_, i) => {
    const a = cast[i % cast.length][0]
    const b = cast[(i + 1) % cast.length][0]
    return `【场景】${places[i % places.length]}\n${a}：${lines[i % lines.length]}\n${b}：${lines[(i + 1) % lines.length]}`
  }).join('\n\n')
  return {
    title: ep.title,
    summary: ep.summary,
    characters: cast.map(([name, appearance]) => ({
      name,
      description: `${appearance.split('，')[0]}，${name === '林深' ? '主角' : '关键关系人'}`,
      appearance
    })),
    script: `${scenes}\n\n（黑场。一声闷响。字幕：第 ${ep.idx} 集 · 完，下一集他将为今晚付出代价。）`
  }
}

function mockStoryboard(p: Project, ep: Episode): ShotDraft[] {
  const cams = ['近景 · 手持跟', '中景 · 固定', '特写 · 缓推', '过肩 · 微晃', '全景 · 低机位', '正反打 · 双人中景']
  const scenes = [
    '雨夜的走廊尽头，林深把伞收起来，水顺着伞尖滴在水泥地上，他抬头看向那扇虚掩的门',
    '苏晚坐在剪辑室唯一亮着的屏幕前，倒影里能看到她身后多了一个人的轮廓',
    '一只手的特写，把一枚 U 盘推到桌沿，指尖停了两秒才松开',
    '地下车库，陈默靠在一辆熄了火的车门上，把文件袋抱在胸前，眼睛盯着通道口',
    '天台，雾还没散，周野把手机举到耳边又放下，风把他的卫衣吹得鼓起来',
    '两人隔着一张桌子对峙，谁都没有先坐下，桌上的水杯映着窗外闪烁的警灯'
  ]
  const dialogue = ['你确定这段不能见光？', '', '签了它。', '我等的就是这句话。', '', '谁在说谎，你自己心里清楚。']
  const base = Math.max(4, Math.min(16, Math.round(p.secondsPerEpisode / 5)))
  return Array.from({ length: base }, (_, i) => {
    const scene = `第 ${ep.idx} 集 · ${scenes[i % scenes.length]}`
    return {
      scene,
      camera: cams[i % cams.length],
      dialogue: dialogue[i % dialogue.length],
      duration: 4 + (i % 3),
      // offline mode binds the names that actually appear in the mock scene text
      cast: NAMES.map(([name]) => name).filter((name) => scene.includes(name))
    }
  })
}

function mockExtract(ep?: Episode): CharacterDraft[] {
  return NAMES.slice(0, 4).map(([name, appearance]) => ({
    name,
    description: name === '林深' ? '主角，前刑警' : '关键关系人',
    appearance
  }))
}

/* ------------------------------------------------------------------ poster */

function escapeXml(s: string): string {
  return s.replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' })[c]!)
}

function wrap(text: string, per: number, max: number): string[] {
  const out: string[] = []
  for (let i = 0; i < text.length && out.length < max; i += per) out.push(text.slice(i, i + per))
  return out
}

/** A deliberate-looking mock still: two-tone cinematic ground, rim-lit figure, grain, caption. */
function posterSvg(opts: { title: string; caption: string; style: StyleId; index: number; tag: string }): string {
  const palettes: Record<StyleId, { deep: string; mid: string; lit: string }> = {
    real: { deep: '#0b1a22', mid: '#1d4354', lit: '#8ecfe0' },
    anime: { deep: '#180d2c', mid: '#43206b', lit: '#f2a6d8' },
    film: { deep: '#1b1206', mid: '#4a3211', lit: '#f0c179' }
  }
  const pal = palettes[opts.style]
  const seed = (opts.index * 37) % 97
  const lines = wrap(opts.caption, 16, 3)
  const tilt = ((opts.index % 5) - 2) * 1.4
  const grain = Array.from({ length: 160 }, (_, i) => {
    const x = (i * 61 + seed * 17) % 720
    const y = (i * 89 + seed * 31) % 1280
    const r = ((i * 7) % 3) + 0.5
    return `<circle cx="${x}" cy="${y}" r="${r}" fill="#fff" opacity="${(0.015 + (i % 5) * 0.01).toFixed(3)}"/>`
  }).join('')
  return `<svg xmlns="http://www.w3.org/2000/svg" width="720" height="1280" viewBox="0 0 720 1280">
  <defs>
    <linearGradient id="bg" x1="0.1" y1="0" x2="0.7" y2="1">
      <stop offset="0" stop-color="${pal.mid}"/><stop offset="0.62" stop-color="${pal.deep}"/>
      <stop offset="1" stop-color="#07090c"/>
    </linearGradient>
    <radialGradient id="halo" cx="0.52" cy="0.34" r="0.5">
      <stop offset="0" stop-color="${pal.lit}" stop-opacity="0.5"/>
      <stop offset="0.6" stop-color="${pal.lit}" stop-opacity="0.12"/>
      <stop offset="1" stop-color="${pal.lit}" stop-opacity="0"/>
    </radialGradient>
    <linearGradient id="body" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#ffffff" stop-opacity="0.26"/>
      <stop offset="0.55" stop-color="#ffffff" stop-opacity="0.1"/>
      <stop offset="1" stop-color="#000000" stop-opacity="0.18"/>
    </linearGradient>
    <radialGradient id="vig" cx="0.5" cy="0.45" r="0.72">
      <stop offset="0.5" stop-color="#000" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity="0.72"/>
    </radialGradient>
    <linearGradient id="fade" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0.55" stop-color="#000" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity="0.66"/>
    </linearGradient>
    <clipPath id="in1"><rect x="0" y="0" width="720" height="1280"/></clipPath>
  </defs>
  <g clip-path="url(#in1)">
    <rect width="720" height="1280" fill="url(#bg)"/>
    <rect width="720" height="1280" fill="url(#halo)"/>
    <g transform="rotate(${tilt} 360 640)">
      <path d="M198 1280 C198 1040 268 928 360 928 C452 928 522 1040 522 1280 Z" fill="url(#body)"/>
      <rect x="330" y="820" width="60" height="120" rx="26" fill="url(#body)"/>
      <ellipse cx="360" cy="730" rx="112" ry="132" fill="url(#body)"/>
      <path d="M360 598 a112 132 0 0 1 96 158" fill="none" stroke="${pal.lit}" stroke-opacity="0.55" stroke-width="3"/>
      <path d="M470 1040 C500 1090 512 1150 514 1220" fill="none" stroke="${pal.lit}" stroke-opacity="0.3" stroke-width="3"/>
    </g>
    <rect x="0" y="0" width="720" height="1280" fill="url(#vig)"/>
    <rect x="0" y="700" width="720" height="580" fill="url(#fade)"/>
    ${grain}
    <g font-family="-apple-system, 'PingFang SC', sans-serif">
      <rect x="52" y="86" width="6" height="22" rx="3" fill="${pal.lit}" fill-opacity="0.8"/>
      <text x="72" y="104" fill="#fff" fill-opacity="0.62" font-size="19" letter-spacing="4">${escapeXml(opts.tag.slice(0, 26))}</text>
      <text x="52" y="988" fill="#fff" font-size="50" font-weight="700" letter-spacing="0.5">${escapeXml(opts.title.slice(0, 10))}</text>
      ${lines
        .map(
          (l, i) =>
            `<text x="52" y="${1038 + i * 36}" fill="#fff" fill-opacity="0.66" font-size="25">${escapeXml(l)}</text>`
        )
        .join('')}
      <text x="52" y="1206" fill="#fff" fill-opacity="0.3" font-size="17" letter-spacing="3">SHORTDRAMA STUDIO · MOCK</text>
    </g>
  </g>
</svg>`
}

/* ------------------------------------------------------------------ public */

/** every generator reports what it cost, so the caller can put a number on the row */
export interface Gen<T> {
  data: T
}

export async function generateOutline(p: Project, signal?: AbortSignal): Promise<Gen<ScriptOutline>> {
  const { llm } = await configs()
  if (llm.mode === 'mock' || !llm.key) return { data: mockOutline(p) }
  const reply = await chat(llm, SYS_OUTLINE, outlinePrompt(p), signal)
  const data = stripJson(reply.content) as { episodes?: { title?: string; summary?: string }[] }
  const episodes = (data.episodes ?? []).slice(0, 40).map((e, i) => ({
    title: (e.title ?? `第 ${i + 1} 集`).slice(0, 20),
    summary: (e.summary ?? '').slice(0, 400)
  }))
  if (!episodes.length) throw new Error('模型没有返回分集大纲')
  return { data: { episodes } }
}

export async function generateEpisodeScript(
  p: Project,
  ep: Episode,
  signal?: AbortSignal
): Promise<Gen<EpisodeScript>> {
  const { llm } = await configs()
  if (llm.mode === 'mock' || !llm.key) return { data: mockEpisode(p, ep) }
  const reply = await chat(llm, SYS_OUTLINE, episodePrompt(p, ep, ep.summary), signal)
  const data = stripJson(reply.content) as Partial<EpisodeScript>
  return { data: {
    title: (data.title ?? ep.title).slice(0, 40),
    summary: (data.summary ?? ep.summary).slice(0, 400),
    characters: (data.characters ?? []).slice(0, 12).map((c) => ({
      name: String(c.name ?? '角色').slice(0, 20),
      description: String(c.description ?? '').slice(0, 120),
      appearance: String(c.appearance ?? '').slice(0, 240)
    })),
    script: String(data.script ?? '')
  } }
}

export async function extractCharactersFrom(
  p: Project,
  ep: Episode | undefined,
  known: string,
  signal?: AbortSignal
): Promise<Gen<CharacterDraft[]>> {
  const { s, llm } = await configs()
  if (llm.mode === 'mock' || !llm.key || !ep) return { data: mockExtract(ep) }
  const reply = await chat(llm, SYS_OUTLINE, characterPrompt(p, ep.script, known), signal)
  const data = stripJson(reply.content) as { characters?: CharacterDraft[] }
  return { data: (data.characters ?? []).slice(0, 8).map((c) => ({
    name: String(c.name ?? '角色').slice(0, 20),
    description: String(c.description ?? '').slice(0, 120),
    appearance: String(c.appearance ?? '').slice(0, 240)
  })) }
}

function toDrafts(data: unknown, limit = 60): ShotDraft[] {
  const shots = ((data as { shots?: ShotDraft[] })?.shots ?? []).slice(0, limit).map((x) => ({
    scene: String(x.scene ?? '').slice(0, 300),
    camera: String(x.camera ?? '').slice(0, 40),
    dialogue: String(x.dialogue ?? '').slice(0, 300),
    duration: Math.min(10, Math.max(2, Math.round(Number(x.duration) || 5))),
    // names for now; jobs.ts maps them onto character ids. A missing field stays
    // undefined (= 没绑定 → 按名字推断), an explicit [] means 空镜.
    cast: Array.isArray(x.cast)
      ? x.cast.map((n) => String(n ?? '').trim()).filter(Boolean).slice(0, 8)
      : undefined,
    // 模型按 JSON 契约返回的是 snake_case；两种写法都认，少一次静默丢字段
    direction: typeof (x as { direction?: unknown }).direction === 'string' ? String((x as { direction?: unknown }).direction).trim().slice(0, 60) : '',
    continuity:
      typeof (x as { continuity?: unknown }).continuity === 'string'
        ? String((x as { continuity?: unknown }).continuity).trim().slice(0, 80)
        : '',
    sceneName:
      typeof (x as { scene_name?: unknown }).scene_name === 'string'
        ? String((x as { scene_name?: unknown }).scene_name).trim().slice(0, 60)
        : typeof x.sceneName === 'string' && x.sceneName.trim()
          ? x.sceneName.trim().slice(0, 60)
          : undefined
  }))
  if (!shots.length) throw new Error('模型没有返回分镜')
  return shots
}

export async function generateStoryboard(
  p: Project,
  ep: Episode,
  chars: string,
  signal?: AbortSignal
): Promise<Gen<ShotDraft[]>> {
  const { llm } = await configs()
  if (llm.mode === 'mock' || !llm.key) return { data: mockStoryboard(p, ep) }
  const reply = await chat(llm, SYS_STORYBOARD, storyboardPrompt(p, ep, chars), signal)
  return { data: toDrafts(stripJson(reply.content)) }
}

/** shots for the lines the first pass dropped */
export async function repairStoryboard(
  p: Project,
  ep: Episode,
  chars: string,
  missing: string[],
  signal?: AbortSignal
): Promise<Gen<ShotDraft[]>> {
  const { s, llm } = await configs()
  if (llm.mode === 'mock' || !llm.key) {
    // offline: one shot per missing line, verbatim
    return {
      data: missing.map((text) => ({
        scene: `${text.slice(0, 40)}（补镜）`,
        camera: '中景 · 固定',
        dialogue: text,
        duration: 5
      }))
    }
  }
  const reply = await chat(llm, SYS_STORYBOARD, storyboardRepairPrompt(p, ep, chars, missing), signal)
  return { data: toDrafts(stripJson(reply.content), 40) }
}

/* ----------------------------------------------------------------- images */

async function openaiImage(
  cfg: ImageConfig,
  prompt: string,
  size: string,
  outFile: string,
  signal?: AbortSignal
): Promise<string> {
  if (!cfg.key) throw new Error('没有配置图像模型的 API Key（设置 → 图像模型）')
  const url = cfg.baseUrl.replace(/\/$/, '') + '/images/generations'
  const body = (withSize: boolean) => ({
    model: cfg.model,
    prompt,
    n: 1,
    response_format: 'b64_json',
    ...(withSize ? { size } : {})
  })
  const call = async (withSize: boolean) => {
    const res = await fetchT(
      url,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${cfg.key}` },
        body: JSON.stringify(body(withSize))
      },
      TIMEOUT.image,
      '图像模型请求',
      signal
    )
    return { ok: res.ok, status: res.status, text: res.ok ? '' : await res.text().catch(() => ''), json: res.ok ? await res.json() : null }
  }
  let r = await call(true)
  if (!r.ok) r = await call(false)
  if (!r.ok)
    throw new Error(`图像模型返回 ${r.status}（POST ${url}，model=${cfg.model}）：${r.text.slice(0, 300)}`)
  const item = (r.json as { data?: { b64_json?: string; url?: string }[] })?.data?.[0]
  if (item?.b64_json) return saveImageBytes(outFile, Buffer.from(item.b64_json, 'base64'))
  if (item?.url) {
    await downloadTo(item.url, outFile, TIMEOUT.download, signal)
    return outFile
  }
  throw new Error('图像模型没有返回图片')
}

export interface RefImage {
  name: string
  path: string
}

export interface GeneratedImage {
  relPath: string
  prompt: string
  model: string
  /** set when the provider refused reference images and we fell back to text only */
  note?: string
  meta?: Record<string, unknown>
}

/**
 * Reference-image generation. Providers disagree about the dialect of
 * `/images/edits`, so try them in order and keep the reason for every refusal:
 *  1. JSON body with the picture as a data URL  (Gemini-style gateways — sends
 *     "JSON request body is required" if you post multipart instead)
 *  2. multipart with `image[]`                  (OpenAI gpt-image-1)
 *  3. multipart with a single `image`           (older OpenAI shapes)
 */
type EditDialect = 'json-data-url' | 'multipart-image-array' | 'multipart-image'

/** uploaded references can be png / jpeg / webp — the data URL must say which */
function mimeOfFile(file: string, buf: Buffer): string {
  const magic = buf.subarray(0, 4).toString('hex')
  if (magic.startsWith('ffd8ff')) return 'image/jpeg'
  if (magic === '89504e47') return 'image/png'
  if (buf.subarray(8, 12).toString() === 'WEBP') return 'image/webp'
  const ext = file.split('.').pop()?.toLowerCase()
  return ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' : ext === 'webp' ? 'image/webp' : 'image/png'
}

async function openaiImageEdit(
  cfg: ImageConfig,
  prompt: string,
  size: string,
  outFile: string,
  refs: string[],
  signal?: AbortSignal
): Promise<{ ok: true; file: string; dialect: EditDialect } | { ok: false; reason: string }> {
  const url = cfg.baseUrl.replace(/\/$/, '') + '/images/edits'
  const headers: Record<string, string> = {}
  if (cfg.key) headers.authorization = `Bearer ${cfg.key}`
  const use = refs.slice(0, 4)

  const loaded = await Promise.all(use.map(async (ref) => ({ ref, buf: await fs.readFile(ref) })))
  const dataUrls = loaded.map(
    ({ ref, buf }) => `data:${mimeOfFile(ref, buf)};base64,${buf.toString('base64')}`
  )

  const attempts: { dialect: EditDialect; init: RequestInit }[] = [
    {
      dialect: 'json-data-url',
      init: {
        method: 'POST',
        headers: { ...headers, 'content-type': 'application/json' },
        // the gateway takes several pictures in one `image` field; a lone string also works
        body: JSON.stringify({
          model: cfg.model,
          prompt,
          n: 1,
          size,
          image: dataUrls.length === 1 ? dataUrls[0] : dataUrls
        })
      }
    }
  ]
  for (const dialect of ['multipart-image-array', 'multipart-image'] as const) {
    const form = new FormData()
    form.append('model', cfg.model)
    form.append('prompt', prompt)
    form.append('n', '1')
    form.append('size', size)
    loaded.forEach(({ ref, buf }, i) => {
      const field = dialect === 'multipart-image' && i === 0 ? 'image' : 'image[]'
      const ext = mimeOfFile(ref, buf).split('/')[1]
      form.append(field, new Blob([new Uint8Array(buf)], { type: mimeOfFile(ref, buf) }), `reference-${i}.${ext}`)
    })
    attempts.push({ dialect, init: { method: 'POST', headers, body: form } })
  }

  const reasons: string[] = []
  for (const { dialect, init } of attempts) {
    const res = await fetchT(url, init, TIMEOUT.image, '图像模型参考生图请求', signal)
    if (!res.ok) {
      const text = (await res.text().catch(() => '')).slice(0, 200)
      reasons.push(`${dialect}: ${res.status} ${text}`)
      continue
    }
    const json = (await res.json()) as { data?: { b64_json?: string; url?: string }[] }
    const item = json.data?.[0]
    if (item?.b64_json) {
      const file = await saveImageBytes(outFile, Buffer.from(item.b64_json, 'base64'))
      return { ok: true, file, dialect }
    }
    if (item?.url) {
      await downloadTo(item.url, outFile, TIMEOUT.download, signal)
      return { ok: true, file: outFile, dialect }
    }
    reasons.push(`${dialect}: 返回里没有图片`)
  }
  return { ok: false, reason: reasons.join(' ｜ ') }
}

/** "keep the reference's own look" vs "keep the character, paint it in the project's style" */
const COMPOSITION =
  '所有出场人物站在同一水平地面、取景比例一致、身高比例均衡；只参考图中人物的长相与服装，不要沿用参考图的构图与取景比例'

function characterPromptFor(
  p: Project,
  appearance: string,
  hasRefs: boolean,
  styleSource: 'project' | 'reference'
): string {
  if (hasRefs && styleSource === 'reference') {
    return `以第一张参考图为准：保持图中人物的长相、发型、服装配色，以及原图的画风（线条、上色方式、比例），不要改写成真人摄影。${appearance}。人物设定图，半身正面，纯色背景，柔和棚拍光，无文字`
  }
  if (hasRefs) {
    return `以参考图为准复现人物设计（发型、脸、服装、配色），画风：${look(p.style)}。${appearance}。人物设定图，半身正面，纯色背景，柔和棚拍光，无文字`
  }
  return `${appearance}。${look(p.style)}。人物设定图，半身正面，纯色背景，柔和棚拍光, 无文字`
}

/** 一场一张定场图：之后这个场景里每张关键帧都把它当第一张参考图 */
export async function imageForScene(
  p: Project,
  sceneName: string,
  signal?: AbortSignal,
  cast: string[] = [],
  castRefs: string[] = []
): Promise<GeneratedImage> {
  const { s, image } = await configs()
  await ensureProjectDirs(p.id)
  const file = path.join(projectDir(p.id), 'keyframes', `scene-${Date.now()}.png`)
  const master = cast.length >= 2
  const prompt = master
    ? `${sceneName}。${look(p.style)}。双人主镜：${cast[0]} 在画面左侧、${cast[1]} 在画面右侧，两人相距一步、同一条水平地面，中景、机位平视、背景完整交代场地；之后所有正反打都要从这一侧、这个背景构成切出去。无文字，无水印`
    : `${sceneName}。${look(p.style)}。定场镜头：广角、无人、光向明确、细节完整，之后再拍这个场景的机位都要与它一致。无文字，无水印`
  const meta = { pictures: 1, model: image.model, scene: true, master }
  if (image.mode === 'api' && image.key) {
    // 主镜里有人的话，把角色卡一起发过去：否则模型会自己画一个"差不多的人"，
    // 之后所有双人镜 / 反打镜都会跟着这张图换装换脸
    if (master && castRefs.length) {
      const edit = await openaiImageEdit(image, prompt, '1536x1024', file, castRefs, signal)
      if (edit.ok) return { relPath: relMedia(edit.file), prompt, model: `${image.model} · 参考图`, meta }
    }
    const plain = await openaiImage(image, prompt, '1536x1024', file, signal)
    return { relPath: relMedia(plain), prompt, model: image.model, meta }
  }
  const svg = posterSvg({ title: sceneName.slice(0, 10), caption: sceneName, style: p.style, index: 7, tag: 'SCENE' })
  throwIfAborted(signal)
  await svgToPng(svg, 720, 1280, file)
  return { relPath: relMedia(file), prompt, model: 'mock-image' }
}

export async function imageForCharacter(
  p: Project,
  characterName: string,
  appearance: string,
  variant: number,
  refs: string[] = [],
  styleSource: 'project' | 'reference' = 'project',
  signal?: AbortSignal
): Promise<GeneratedImage> {
  const { s, image } = await configs()
  await ensureProjectDirs(p.id)
  const file = path.join(projectDir(p.id), 'characters', `${slug(characterName)}-${Date.now()}-${variant}.png`)
  const prompt = characterPromptFor(p, appearance, refs.length > 0, styleSource)
  const meta = { pictures: 1, model: image.model, refs: refs.length }
  if (image.mode === 'api' && image.key && refs.length > 0) {
    const edit = await openaiImageEdit(image, prompt, '1024x1536', file, refs, signal)
    if (edit.ok) return { relPath: relMedia(edit.file), prompt, model: `${image.model} · 参考图`, meta: { ...meta, refsUsed: true } }
    const plain = await openaiImage(image, prompt, '1024x1536', file, signal)
    return {
      relPath: relMedia(plain),
      prompt,
      model: `${image.model} · 参考图未用`,
      note: edit.reason,
      meta: { ...meta, refsUsed: false }
    }
  }
  if (image.mode === 'mock' || !image.key) {
    const svg = posterSvg({
      title: characterName,
      caption: appearance,
      style: p.style,
      index: variant,
      tag: `CHARACTER 0${variant + 1}`
    })
    throwIfAborted(signal)
    await svgToPng(svg, 720, 1280, file)
    return { relPath: relMedia(file), prompt, model: 'mock-image' }
  }
  const plain = await openaiImage(image, prompt, '1024x1536', file, signal)
  return { relPath: relMedia(plain), prompt, model: image.model, meta }
}

export async function imageForKeyframe(
  p: Project,
  shot: Shot,
  cast: { name: string; appearance: string }[],
  refs: RefImage[] = [],
  /** the project's look anchor: a picture whose style every keyframe must match */
  anchor: string | null = null,
  /** every character in this shot follows its reference picture's look */
  referenceLook = false,
  signal?: AbortSignal,
  /** 本场定场图：排在最前，先锁住布景与光向 */
  scene: RefImage | null = null,
  /** 同一集里紧挨着的上一镜：站位、朝向、景别要接得上 */
  prev: { camera: string; direction: string; scene?: string; continuity?: string } | null = null,
  /** 上一镜的最后一帧：同空间、同光向最硬的证据 */
  prevFrame: string | null = null
): Promise<GeneratedImage> {
  const { s, image } = await configs()
  await ensureProjectDirs(p.id)
  const file = path.join(projectDir(p.id), 'keyframes', `ep${shot.idx}-${Date.now()}.png`)
  const meta = { pictures: 1, model: image.model, refs: refs.length }
  const castText = cast.map((c) => `${c.name}：${c.appearance}`).join('；')
  const styleLine = referenceLook
    ? '以参考图为准保持人物设计与原图画风（线条、上色方式），不要改写成真人摄影'
    : `${look(p.style)}${refs.length ? '。保持参考图中的人物设计（发型、脸、服装、配色）' : ''}`
  // 布景排第一（同一场景的每张关键帧都从它出发），画风基准第二，人物随后
  const named: RefImage[] = [
    ...(prevFrame
      ? [{ name: '上一镜的最后一帧（同一空间、同一光向；正反打时人物朝向要反过来，不要照抄构图）', path: prevFrame }]
      : []),
    ...(scene ? [scene] : []),
    ...(anchor ? [{ name: '画风基准（只取画风，不要取其中的人物）', path: anchor }] : []),
    ...refs
  ].slice(0, 4)
  // say which picture is which character — otherwise a multi-reference call shuffles faces
  const refLine = named.length
    ? `参考图说明：${labelRefs(named.map((r) => r.name))}${anchor ? '；画风必须与画风基准那张一致' : ''}；每个人物的长相、发型、服装以对应参考图为准`
    : ''
  // 切镜的连续性：站位/朝向不能左右翻转，景别要接上
  const axis = shot.direction ? `本镜站位：${shot.direction}。` : ''
  const continuity = prev
    ? `上一镜：${prev.scene ? `${prev.scene}；` : ''}${prev.camera ? `「${prev.camera}」` : ''}${
        prev.direction ? `（${prev.direction}）` : ''
      }。本镜与它同一侧、同一段背景、同一光源方向，不要左右镜像，景别要么更近要么更远一档。` +
      (prev.continuity ? `动作接点：${prev.continuity}` : '')
    : ''
  const prompt = `${shot.scene}。${castText ? `角色外观：${castText}。` : ''}${axis}${continuity}${refLine ? `${refLine}。` : ''}${refs.length ? `${COMPOSITION}。` : ''}${styleLine}。竖屏 9:16 构图，无文字，无水印`
  if (image.mode === 'api' && image.key && named.length > 0) {
    const edit = await openaiImageEdit(
      image,
      prompt,
      '1024x1536',
      file,
      named.map((r) => r.path),
      signal
    )
    if (edit.ok)
      return {
        relPath: relMedia(edit.file),
        prompt,
        model: `${image.model} · 参考图`,
        meta: { ...meta, refsUsed: true }
      }
    const plain = await openaiImage(image, prompt, '1024x1536', file, signal)
    return {
      relPath: relMedia(plain),
      prompt,
      model: `${image.model} · 参考图未用`,
      note: edit.reason,
      meta: { ...meta, refsUsed: false }
    }
  }
  if (image.mode === 'mock' || !image.key) {
    const svg = posterSvg({
      title: shot.camera || `SHOT ${shot.idx}`,
      caption: shot.scene,
      style: p.style,
      index: shot.idx,
      tag: `SHOT ${String(shot.idx).padStart(2, '0')} · ${shot.camera}`
    })
    throwIfAborted(signal)
    await svgToPng(svg, 720, 1280, file)
    return { relPath: relMedia(file), prompt, model: 'mock-image' }
  }
  const plain = await openaiImage(image, prompt, '1024x1536', file, signal)
  return { relPath: relMedia(plain), prompt, model: image.model, meta }
}

/* ------------------------------------------------------------------ videos */

export type VideoVia =
  | 'omni-multipart'
  | 'omni-json'
  | 'input_reference'
  | 'image'
  | 'json-image'
  | 'json-text'

export interface GeneratedVideo {
  relPath: string
  prompt: string
  model: string
  /** seconds actually requested from the provider (already clamped to the plan) */
  duration: number
  /** which request shape actually produced this clip */
  via?: VideoVia
  note?: string
  meta?: Record<string, unknown>
  /** the decision this shot's request was built from */
  plan: VideoPlan
}

export interface VideoInput {
  /** stored keyframe path, relative to the media root */
  keyframeRel: string | null
  /** the characters this shot actually contains — their looks belong in the prompt */
  cast: { name: string; appearance: string }[]
  /** their reference pictures, in character order */
  refs: RefImage[]
  /** reference clips the user attached to this shot */
  refVideos: RefImage[]
  referenceLook: boolean
  signal?: AbortSignal
}

/**
 * A canceled or failed run never leaves a half-written mp4 behind, and nothing
 * about the request is decided here: `planVideo` in shared/video.ts owns the
 * judgement (which task, how many pictures, what duration) so the board can
 * show the same answer.
 */
export async function videoForShot(
  p: Project,
  shot: Shot,
  input: VideoInput
): Promise<GeneratedVideo> {
  const out = path.join(projectDir(p.id), 'videos', `ep${shot.idx}-${Date.now()}.mp4`)
  try {
    return await renderVideo(p, shot, input, out)
  } catch (e) {
    await fs.rm(out, { force: true })
    throw e
  }
}

async function renderVideo(
  p: Project,
  shot: Shot,
  input: VideoInput,
  out: string
): Promise<GeneratedVideo> {
  const { s, video } = await configs()
  await ensureProjectDirs(p.id)

  const dialect = resolveDialect(video.protocol, video.model)
  const plan = planVideo({
    dialect,
    hasKeyframe: Boolean(input.keyframeRel),
    refCount: input.refs.length,
    refVideoCount: input.refVideos.length,
    requestedDuration: shot.duration,
    cap: video.maxDuration
  })

  // the keyframe keeps picture one: "第1张是首帧" is what makes an image_to_video clip start where you framed it
  const keyframe: RefImage[] =
    plan.keyframe && input.keyframeRel
      ? [{ name: '本镜首帧', path: absMedia(input.keyframeRel) }]
      : []
  const images = [...keyframe, ...input.refs].slice(0, plan.images)
  const refVideos = input.refVideos.slice(0, plan.videos)
  const prompt = videoPrompt(p, shot, plan, images, input)
  const note = composeNote(plan, input.keyframeRel)
  const meta: Record<string, unknown> = {
    task: plan.task,
    images: plan.images,
    videos: plan.videos,
    resolution: video.resolution,
    seconds: plan.duration,
    dialect: plan.dialect
  }
  /** what actually produced the file: the request shape and the bytes on disk */
  const finish = async (via: VideoVia): Promise<GeneratedVideo> => {
    const size = await fs.stat(out).then((st) => st.size).catch(() => 0)
    return {
      relPath: relMedia(out),
      prompt,
      model: video.model || 'video-http',
      duration: plan.duration,
      via,
      note,
      meta: { ...meta, via, bytes: size },
      plan
    }
  }

  if (video.mode === 'mock' || !video.url) {
    // Text-to-video has no still to start from: render one from the prompt first,
    // so the offline path still produces a real, playable file.
    const still = input.keyframeRel ?? (await syntheticFrame(p, shot, prompt))
    try {
      await kenBurnsVideo(absMedia(still), out, plan.duration, input.signal)
    } finally {
      if (!input.keyframeRel) await fs.rm(absMedia(still), { force: true })
    }
    return {
      relPath: relMedia(out),
      prompt,
      model: 'mock-video',
      duration: plan.duration,
      via: plan.images ? 'input_reference' : 'json-text',
      note,
      meta,
      plan
    }
  }

  const submitted = await submitVideo(video, plan, prompt, images, refVideos, input.signal)
  const body = submitted.body
  const via = submitted.via

  const immediate = pickUrl(body)
  if (immediate) {
    await downloadTo(immediate, out, TIMEOUT.download, input.signal)
    return finish(via)
  }

  const taskId = String(body.task_id ?? body.id ?? '')
  if (!taskId) throw new Error('视频服务没有返回 video_url 或 task_id')

  const base = video.url.replace(/\/$/, '')
  const headers: Record<string, string> = { 'content-type': 'application/json' }
  if (video.key) headers.authorization = `Bearer ${video.key}`

  try {
    for (let i = 0; i < 120; i++) {
      await new Promise((r) => setTimeout(r, 3000))
      const res = await fetchT(`${base}/${taskId}`, { headers }, TIMEOUT.videoPoll, '视频服务轮询', input.signal)
      if (!res.ok) continue
      const j = (await res.json()) as Record<string, unknown>
      const status = String(j.status ?? j.state ?? '').toLowerCase()
      const url = pickUrl(j)
      if (url) {
        await downloadTo(url, out, TIMEOUT.download, input.signal)
        return finish(via)
      }
      if (['failed', 'error', 'canceled', 'cancelled'].includes(status)) {
        throw new Error(`视频生成失败：${status}${j.error ? ` · ${JSON.stringify(j.error).slice(0, 200)}` : ''}`)
      }
      // OpenAI 风格：任务完成但视频在 /{task}/content 上，而不是一个地址
      if (['completed', 'succeeded', 'success', 'done'].includes(status)) {
        const content = await fetchT(
          `${base}/${taskId}/content`,
          { headers },
          TIMEOUT.download,
          '视频下载',
          input.signal
        )
        if (content.ok) {
          await fs.mkdir(path.dirname(out), { recursive: true })
          await fs.writeFile(out, Buffer.from(await content.arrayBuffer()))
          return finish(via)
        }
        throw new Error(
          `视频任务 ${status}，但没有返回 video_url，/content 也拿不到文件（${content.status}）`
        )
      }
    }
    throw new Error('视频生成超时（6 分钟没有说话）：任务可能卡在服务端，重跑或换服务')
  } catch (e) {
    if (input.signal?.aborted) await notifyCancel(base, taskId, headers)
    throw e
  }
}

const COMPOSITION_VIDEO =
  '所有人站在同一水平地面、身高比例均衡；只取参考图中人物的长相与服装，不复刻参考图的构图'

function videoPrompt(p: Project, shot: Shot, plan: VideoPlan, images: RefImage[], input: VideoInput): string {
  const castText = input.cast.map((c) => `${c.name}：${c.appearance}`).join('；')
  const styleLine = input.referenceLook
    ? '画风：保持参考图的原图画风（线条、上色方式），不要真人摄影'
    : `画风：${look(p.style)}`
  const labels = images.length
    ? `参考图说明：${labelRefs(images.map((r) => r.name))}；每个人物的长相与服装以对应参考图为准`
    : ''
  const refVideos = plan.videos
    ? `参考视频 ${plan.videos} 条：只取其中的运镜、节奏与画面质感，不要复刻其中的人物长相`
    : ''
  // 实测：不加这段，模型换个景别就把人物重画成另一个人（第 5 镜银发变黑发、第 9 镜风衣变背心）
  const consistency = input.cast.length
    ? `人物一致性（硬要求）：${input.cast
        .map((c) => c.name)
        .join('、')}的长相、发型、发色、服装必须与参考图/首帧完全一致，全程不得换装、不得改脸、不得变成另一个人；` +
      '同一个人在任何时刻都必须看起来是同一个人；只出现上面列出的人物，不要新增人物。'
    : ''
  // 台词进视频提示词：omni 带原生音轨，让它边演边说，口型才对得上
  const line = subtitleText(shot.dialogue)
  const speech = line
    ? `台词（原样，一个字都不要改；用正常说话的语速与情绪，不要念白腔）：${line}`
    : ''
  return [
    shot.scene,
    castText ? `出场人物：${castText}` : '',
    speech,
    labels,
    refVideos,
    consistency,
    images.length ? COMPOSITION_VIDEO : '',
    styleLine,
    // 镜头内运动是「每镜像另一个片场」的一半原因：只留极轻微的呼吸感
    shot.direction ? `站位：${shot.direction}，全程不要左右翻转` : '',
    `机位：${shot.camera}，镜头不动或只有极轻微手持呼吸感，不要推拉摇移`,
    // 实测模型会在画面里烧出「敲打」这类拟声字，短剧成片里不需要
    '画面里绝对不要出现任何文字：不要字幕、不要姓名条/角色介绍标签、不要拟声字、不要台标水印（实测模型爱自己加「角色名」名牌）',
    // 每镜都自带一段配乐的话，拼起来就是每 3 秒换一首曲子
    '声音只有现场环境音与人物说话声，不要背景音乐、不要配乐、不要音效卡点',
    `竖屏 9:16，${plan.duration} 秒`
  ]
    .filter(Boolean)
    .join('。')
}

/** everything that was dropped, clamped or assumed — the board shows this verbatim */
function composeNote(plan: VideoPlan, keyframeRel: string | null): string | undefined {
  const parts = [...plan.notes]
  if (plan.dialect === 'generic' && !keyframeRel) parts.unshift('这一镜没有首帧，本次是纯文生')
  if (plan.dialect === 'omni' && plan.images === 0) parts.unshift('本次是纯文生')
  return parts.length ? parts.join('；') : undefined
}

interface Submission {
  body: Record<string, unknown>
  via: VideoVia
}

/**
 * Submit with a hard deadline. A timeout or a dropped connection does *not*
 * fall through to the next request shape: the gateway may well have created the
 * job before the response was lost, and re-posting would quietly bill twice.
 */
async function post(
  url: string,
  init: RequestInit,
  signal?: AbortSignal
): Promise<Response> {
  try {
    return await fetchT(url, init, TIMEOUT.videoSubmit, '视频服务提交', signal)
  } catch (e) {
    if (e instanceof Canceled) throw e
    throw new Error(
      `${(e as Error).message}｜请求可能在服务端已经创建过任务，先去网关日志确认再重跑，避免重复计费`
    )
  }
}

async function submitVideo(
  video: VideoConfig,
  plan: VideoPlan,
  prompt: string,
  images: RefImage[],
  refVideos: RefImage[],
  signal?: AbortSignal
): Promise<Submission> {
  const base = video.url.replace(/\/$/, '')
  const auth: Record<string, string> = video.key ? { authorization: `Bearer ${video.key}` } : {}
  const reasons: string[] = []

  if (plan.dialect === 'omni') {
    const fields = {
      model: video.model || '',
      prompt,
      duration: String(plan.duration),
      resolution: video.resolution
    }

    // multipart first: 6 pictures + 3 clips as data URLs would be a ~100MB JSON body
    if (!images.length && !refVideos.length) {
      const res0 = await post(
        base,
        {
          method: 'POST',
          headers: { ...auth, 'content-type': 'application/json' },
          body: JSON.stringify({ ...fields, duration: plan.duration, aspect_ratio: '9:16' })
        },
        signal
      )
      if (res0.ok) return { body: (await res0.json()) as Record<string, unknown>, via: 'omni-json' }
      reasons.push(`json: ${res0.status} ${(await res0.text().catch(() => '')).slice(0, 200)}`)
      throw new Error(errorFor(base, res0.status, reasons))
    }

    const form = new FormData()
    for (const [k, v] of Object.entries(fields)) form.append(k, v)
    form.append('seconds', String(plan.duration))
    form.append('aspect_ratio', '9:16')
    for (const [i, ref] of images.entries()) {
      const file = await webSafeImage(ref.path)
      const buf = await fs.readFile(file)
      form.append('image[]', new Blob([new Uint8Array(buf)], { type: mimeOfFile(file, buf) }), `image-${i + 1}.${extOf(file)}`)
    }
    for (const [i, ref] of refVideos.entries()) {
      const buf = await fs.readFile(ref.path)
      form.append('video_reference', new Blob([new Uint8Array(buf)], { type: videoMimeOfFile(ref.path, buf) }), `reference-${i + 1}.${extOf(ref.path)}`)
    }
    const res = await post(base, { method: 'POST', headers: auth, body: form }, signal)
    if (res.ok) return { body: (await res.json()) as Record<string, unknown>, via: 'omni-multipart' }
    reasons.push(`multipart: ${res.status} ${(await res.text().catch(() => '')).slice(0, 200)}`)

    const payload: Record<string, unknown> = {
      ...fields,
      duration: plan.duration,
      aspect_ratio: '9:16'
    }
    if (images.length) payload.images = await Promise.all(images.map((i) => dataUrlOf(i.path)))
    if (refVideos.length) payload.videos = await Promise.all(refVideos.map((v) => dataUrlOf(v.path)))
    const res2 = await post(
      base,
      { method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: JSON.stringify(payload) },
      signal
    )
    if (res2.ok) return { body: (await res2.json()) as Record<string, unknown>, via: 'omni-json' }
    reasons.push(`json: ${res2.status} ${(await res2.text().catch(() => '')).slice(0, 200)}`)
    throw new Error(errorFor(base, res2.status, reasons))
  }

  // generic endpoint: the historical ladder — a first-frame *file* under two
  // field names, then the same picture as a JSON data URL, then plain text.
  const model = video.model || ''
  const promptText = prompt
  if (plan.keyframe) {
    const first = images[0]
    const buf = await fs.readFile(first.path)
    const mime = mimeOfFile(first.path, buf)
    for (const field of ['input_reference', 'image'] as const) {
      const form = new FormData()
      form.append('model', model)
      form.append('prompt', promptText)
      form.append('seconds', String(plan.duration))
      form.append('duration', String(plan.duration))
      form.append('aspect_ratio', '9:16')
      form.append(field, new Blob([new Uint8Array(buf)], { type: mime }), 'first-frame.png')
      const res = await post(base, { method: 'POST', headers: auth, body: form }, signal)
      if (res.ok) return { body: (await res.json()) as Record<string, unknown>, via: field }
      reasons.push(`${field} multipart: ${res.status} ${(await res.text().catch(() => '')).slice(0, 160)}`)
    }
  }

  const payload: Record<string, unknown> = {
    model,
    prompt: promptText,
    duration: plan.duration,
    aspect_ratio: '9:16'
  }
  if (plan.keyframe && images[0]) payload.image = await dataUrlOf(images[0].path)
  if (images.length > 1) {
    payload.references = await Promise.all(images.slice(1).map((r) => dataUrlOf(r.path)))
    payload.reference_names = images.slice(1).map((r) => r.name)
  }
  const res = await post(
    base,
    { method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: JSON.stringify(payload) },
    signal
  )
  if (!res.ok) {
    reasons.push(`json: ${res.status} ${(await res.text().catch(() => '')).slice(0, 160)}`)
    throw new Error(errorFor(base, res.status, reasons))
  }
  return { body: (await res.json()) as Record<string, unknown>, via: plan.keyframe ? 'json-image' : 'json-text' }
}

async function dataUrlOf(file: string): Promise<string> {
  const safe = await webSafeImage(file)
  const buf = await fs.readFile(safe)
  return `data:${mimeOfFile(safe, buf)};base64,${buf.toString('base64')}`
}

/**
 * 网关的错误体里通常已经说清楚原因（额度不足、参数不对），
 * 翻成一句用户能动手解决的话，而不是只丢一串 JSON。
 */
function errorFor(base: string, status: number, reasons: string[]): string {
  const joined = reasons.join(' ｜ ')
  if (/pre_consume_token_quota_failed|quota is not enough|insufficient/i.test(joined)) {
    return `网关额度不足：这次要预付的钱超过了令牌剩余额度（去网关后台充值或调高这个令牌的额度再跑）。原始返回：${joined.slice(0, 200)}`
  }
  if (/unsupported|not support|invalid_request/i.test(joined)) {
    return `视频服务拒绝了这个请求（${status}）：${joined.slice(0, 260)}`
  }
  return `视频服务返回失败（POST ${base}）：${joined}`
}

/** Best-effort: some vendors can really stop the job; most just 404 here. */
async function notifyCancel(base: string, taskId: string, headers: Record<string, string>): Promise<void> {
  try {
    await fetchT(`${base}/${taskId}`, { method: 'DELETE', headers }, 5_000, '取消通知')
  } catch {
    /* the job is already canceled locally; the provider can keep or drop it */
  }
}

/** A still that stands in for a missing keyframe on the offline text-to-video path. */
async function syntheticFrame(p: Project, shot: Shot, prompt: string): Promise<string> {
  const dir = path.join(projectDir(p.id), 'videos')
  await fs.mkdir(dir, { recursive: true })
  const file = path.join(dir, `_frame-${shot.idx}-${Date.now()}.png`)
  await svgToPng(
    posterSvg({
      title: shot.camera || `SHOT ${shot.idx}`,
      caption: shot.scene || prompt,
      style: p.style,
      index: shot.idx,
      tag: `TEXT2VIDEO · SHOT ${String(shot.idx).padStart(2, '0')}`
    }),
    720,
    1280,
    file
  )
  return relMedia(file)
}

function extOf(file: string): string {
  return (file.split('.').pop() ?? 'bin').toLowerCase()
}

/** the router only takes mp4 / quicktime / webm / mkv for reference clips */
function videoMimeOfFile(file: string, buf: Buffer): string {
  if (buf.subarray(4, 8).toString('latin1') === 'ftyp') {
    return buf.subarray(8, 12).toString('latin1') === 'qt  ' ? 'video/quicktime' : 'video/mp4'
  }
  if (buf.subarray(0, 4).toString('hex') === '1a45dfa3') {
    return extOf(file) === 'mkv' ? 'video/x-matroska' : 'video/webm'
  }
  const ext = extOf(file)
  if (ext === 'mov') return 'video/quicktime'
  if (ext === 'webm') return 'video/webm'
  if (ext === 'mkv') return 'video/x-matroska'
  return 'video/mp4'
}

function pickUrl(obj: Record<string, unknown>): string | null {
  const direct = obj.video_url ?? obj.url ?? obj.output ?? obj.result
  if (typeof direct === 'string' && /^https?:/.test(direct)) return direct
  for (const v of Object.values(obj)) {
    if (v && typeof v === 'object') {
      const nested = pickUrl(v as Record<string, unknown>)
      if (nested) return nested
    }
  }
  return null
}

/* ------------------------------------------------------------------ helper */

function slug(s: string): string {
  return s.replace(/[^\w\u4e00-\u9fa5-]/g, '').slice(0, 24) || 'char'
}

export async function testProvider(slot: 'llm' | 'image' | 'video' | 'tts'): Promise<string> {
  const { s, llm, image, video, tts } = await configs()
  if (slot === 'tts') {
    if (tts.mode === 'mock') return '配音现在是 Mock 模式（按字数生成等长静音）'
    if (!tts.key) throw new Error('配音是真实模式，但没有配置 API Key')
    const probe = await synthesizeVoice('你好', tts.voice, path.join(projectDir('_probe'), 'tts-probe.wav'))
    return `连通，已生成 ${probe.model} 的测试音频`
  }
  if (slot === 'llm') {
    if (llm.mode === 'mock') return '语言模型现在是 Mock 模式，未调用真实模型'
    const reply = await chat(llm, '你是一个连通性测试助手。', '只回复两个字：正常')
    return `连通，模型回复：${reply.content.slice(0, 40)}`
  }
  if (slot === 'image') {
    if (image.mode === 'mock') return '图像模型现在是 Mock 模式（本地渲染）'
    if (!image.key) throw new Error('图像模型是真实模式，但没有配置 API Key')
    return '已保存端点与 Key；实际连通性在生成第一张图时验证'
  }
  if (video.mode === 'mock') return '视频模型现在是 Mock 模式（本地 ffmpeg 出片）'
  if (!video.url) throw new Error('视频模型是 HTTP 模式，但没有填服务地址')
  const dialect = resolveDialect(video.protocol, video.model)
  return `已保存服务地址与模型名（按 ${dialect === 'omni' ? 'Omni' : '通用'} 规则发请求）；实际连通性在生成第一个片段时验证`
}
