/** Gemini 预置音色（网关把 OpenAI 的 voice 名映射到这些名字，未知则回落 Kore） */
export const TTS_VOICES: { id: string; label: string }[] = [
  { id: 'Kore', label: 'Kore · 女声·沉稳' },
  { id: 'Aoede', label: 'Aoede · 女声·明亮' },
  { id: 'Leda', label: 'Leda · 女声·年轻' },
  { id: 'Zephyr', label: 'Zephyr · 女声·轻柔' },
  { id: 'Charon', label: 'Charon · 男声·低沉' },
  { id: 'Puck', label: 'Puck · 男声·活泼' },
  { id: 'Fenrir', label: 'Fenrir · 男声·磁性' },
  { id: 'Orus', label: 'Orus · 男声·稳重' }
]

export const DEFAULT_VOICE = 'Kore'
