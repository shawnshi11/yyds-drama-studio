import type { Asset, Character } from '../../shared/types'

export function ago(ts: number): string {
  const d = Date.now() - ts
  if (d < 60_000) return '刚刚'
  if (d < 3_600_000) return `${Math.floor(d / 60_000)} 分钟前`
  if (d < 86_400_000) return `${Math.floor(d / 3_600_000)} 小时前`
  return `${Math.floor(d / 86_400_000)} 天前`
}

export function fmtSeconds(s: number): string {
  return `${Math.round(s)}s`
}

export function charCount(text: string): number {
  return text.replace(/\s/g, '').length
}

export function assetMap(assets: Asset[]): Map<string, Asset> {
  return new Map(assets.map((a) => [a.id, a]))
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`
}

/** how many reference pictures the main process would send for this cast (mirrors characterRefPaths) */
export function refCountFor(cast: Character[]): number {
  let n = 0
  for (const c of cast) {
    const images = (c.candidates ?? []).filter((a) => a.kind === 'image')
    const primary = c.refAssetId ? images.find((a) => a.id === c.refAssetId) : undefined
    if (primary) n++
    n += images.filter((a) => a.source === 'upload' && a.id !== primary?.id).length
  }
  return Math.min(6, n)
}
