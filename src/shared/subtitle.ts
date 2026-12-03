/**
 * Subtitles from a storyboard.
 *
 * Pure: shots in timeline order in, SRT/ASS text out. The renderer uses it to
 * show what the export will contain, the exporter uses the same functions — so
 * "what you see in the preview" cannot drift from "what got burned in".
 */

export interface SubtitleCue {
  index: number
  startSec: number
  endSec: number
  text: string
}

export interface CueSource {
  dialogue: string
  duration: number
}

/** a leading 「名字：」/「名字:」 is a speaker label, not something to read on screen */
const SPEAKER = /^\s*([^：:（）()]{1,14})[：:]\s*(?:（[^）]*）)?\s*(.*)$/

export function subtitleText(raw: string): string {
  const text = (raw ?? '').replace(/\s+/g, ' ').trim()
  if (!text) return ''
  const m = SPEAKER.exec(text)
  if (!m) return text
  // 「苏晚：（冷冷地）你确定」 → 「你确定」；括号里的动作本来就不是台词
  return (m[2] ?? '').trim() || m[1].trim()
}

/** one cue per shot that has dialogue; empty shots still advance the clock */
export function buildCues(shots: CueSource[], startAt = 0): SubtitleCue[] {
  const cues: SubtitleCue[] = []
  let at = startAt
  for (const shot of shots) {
    const text = subtitleText(shot.dialogue ?? '')
    const duration = Number(shot.duration) > 0 ? Number(shot.duration) : 0
    if (text && duration > 0) {
      cues.push({ index: cues.length + 1, startSec: at, endSec: at + duration, text })
    }
    at += duration
  }
  return cues
}

/** full-width characters count 1, latin 0.5 — the only thing that decides line breaks */
function widthOf(ch: string): number {
  return /[\u3000-\u9fff\uff00-\uffef]/.test(ch) ? 1 : 0.5
}

export function wrapSubtitle(text: string, perLine = 14, maxLines = 3): string[] {
  const PUNCT_ONLY = /^[、。！？…，；：,.!?;:）)」』】]+$/

  const wrapAt = (per: number): string[] => {
    const lines: string[] = []
    let line = ''
    let used = 0
    for (const ch of text) {
      const w = widthOf(ch)
      if (used + w > per && line) {
        lines.push(line)
        line = ''
        used = 0
        if (lines.length === maxLines) break
      }
      line += ch
      used += w
    }
    if (line && lines.length < maxLines) lines.push(line)
    return lines
  }

  let lines = wrapAt(perLine)

  // 一行只剩「？！」这种标点很难看。把整段窄一个字重排，而不是把标点并回去（会超宽）
  // 或从上一行掰两个字下来（会把「机场」这种词拆开）。
  for (let narrower = perLine - 1; narrower >= perLine - 3; narrower--) {
    if (lines.length < 2 || !PUNCT_ONLY.test(lines[lines.length - 1])) break
    lines = wrapAt(narrower)
  }

  if (lines.length === maxLines && lines.join('').length < text.length) {
    // an overlong line is truncated, not silently cut mid-word somewhere invisible
    const last = lines[maxLines - 1]
    lines[maxLines - 1] = last.length > 1 ? last.slice(0, last.length - 1) + '…' : last + '…'
  }
  return lines
}

/* ------------------------------------------------------------------- srt */

function srtTime(sec: number): string {
  const ms = Math.max(0, Math.round(sec * 1000))
  const h = Math.floor(ms / 3_600_000)
  const m = Math.floor((ms % 3_600_000) / 60_000)
  const s = Math.floor((ms % 60_000) / 1000)
  const rest = ms % 1000
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')},${String(rest).padStart(3, '0')}`
}

export function formatSrt(cues: SubtitleCue[], perLine = 14): string {
  return cues
    .map((c, i) => {
      const body = wrapSubtitle(c.text, perLine).join('\n')
      return `${i + 1}\n${srtTime(c.startSec)} --> ${srtTime(c.endSec)}\n${body}\n`
    })
    .join('\n')
}

/* ------------------------------------------------------------------- ass */

function assTime(sec: number): string {
  const cs = Math.max(0, Math.round(sec * 100))
  const h = Math.floor(cs / 360_000)
  const m = Math.floor((cs % 360_000) / 6000)
  const s = Math.floor((cs % 6000) / 100)
  const rest = cs % 100
  return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(rest).padStart(2, '0')}`
}

/**
 * ASS sized for the 720×1280 canvas the exporter normalises to. Bottom-centred,
 * thick black outline: the only styling that survives every background.
 */
export function formatAss(
  cues: SubtitleCue[],
  opts: { width?: number; height?: number; fontSize?: number; perLine?: number } = {}
): string {
  const width = opts.width ?? 720
  const height = opts.height ?? 1280
  const fontSize = opts.fontSize ?? Math.round(width * 0.064)
  const perLine = opts.perLine ?? 14
  const marginV = Math.round(height * 0.085)
  const head = `[Script Info]
ScriptType: v4.00+
PlayResX: ${width}
PlayResY: ${height}
WrapStyle: 2
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Main,PingFang SC,${fontSize},&H00FFFFFF,&H00FFFFFF,&H00101010,&H64000000,-1,0,0,0,100,100,1,0,1,3,1,2,40,40,${marginV},1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
`
  const events = cues
    .map((c) => {
      const body = wrapSubtitle(c.text, perLine).join('\\N')
      return `Dialogue: 0,${assTime(c.startSec)},${assTime(c.endSec)},Main,,0,0,0,,${body}`
    })
    .join('\n')
  return head + events + '\n'
}
