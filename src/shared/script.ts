/**
 * The one place that reads a screenplay. Used by the storyboard generator (to force
 * line-by-line fidelity) and by the board UI (to show how much of the script the
 * shots actually cover) — so both agree on what a "line" is.
 */

export interface ScriptLine {
  /** stable key: scene index + line index */
  key: string
  scene: string
  speaker: string
  action: string
  text: string
  /** a spoken line (or voice-over) that must appear verbatim in some shot */
  needsCoverage: boolean
}

const SCENE = /^【场景】(.*)$/
const DIALOGUE = /^([^：:（(]{1,14})[：:]\s*(?:（([^）]*)）)?\s*(.*)$/

export function parseScriptLines(script: string): ScriptLine[] {
  const out: ScriptLine[] = []
  let scene = ''
  let sceneIndex = 0
  let lineIndex = 0
  for (const raw of script.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line) continue
    const s = SCENE.exec(line)
    if (s) {
      scene = s[1].trim()
      sceneIndex++
      lineIndex = 0
      continue
    }
    const d = DIALOGUE.exec(line)
    if (!d) continue
    lineIndex++
    const text = (d[3] ?? '').trim()
    out.push({
      key: `${sceneIndex}-${lineIndex}`,
      scene,
      speaker: d[1].trim(),
      action: (d[2] ?? '').trim(),
      text,
      // a line with no words is pure action: the model may describe it freely
      needsCoverage: text.length >= 2
    })
  }
  return out
}

/** punctuation and spacing must never decide whether a line "counts" */
export function normalizeLine(text: string): string {
  return text
    .replace(/[\s，。！？、：；…—–\-“”"'‘’（）()《》〈〉·,.!?;:]/g, '')
    .replace(/…/g, '')
}

export function covers(dialogue: string, line: ScriptLine): boolean {
  const want = normalizeLine(line.text)
  if (want.length < 2) return true
  return normalizeLine(dialogue).includes(want)
}

export interface Coverage {
  total: number
  covered: number
  missing: ScriptLine[]
}

export function coverage(targets: { dialogue: string }[], lines: ScriptLine[]): Coverage {
  const needed = lines.filter((l) => l.needsCoverage)
  const missing = needed.filter((l) => !targets.some((t) => covers(t.dialogue, l)))
  return { total: needed.length, covered: needed.length - missing.length, missing }
}
