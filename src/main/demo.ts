import { listEpisodes, listJobs, listProjects, getProject } from './db'
import { enqueue } from './jobs'
import type { JobType } from '../shared/types'

/** dev-only: drive the whole pipeline once so a fresh install has something to look at */
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

async function idle(timeoutMs = 12 * 60_000): Promise<void> {
  const started = Date.now()
  for (;;) {
    const busy = listJobs().some((j) => j.status === 'queued' || j.status === 'running')
    if (!busy) return
    if (Date.now() - started > timeoutMs) throw new Error('seeding timed out')
    await sleep(700)
  }
}

async function run(type: JobType, projectId: string, label: string, payload: Record<string, string>) {
  enqueue(type, projectId, label, payload)
  await idle()
}

export async function seedDemo(): Promise<void> {
  const existing = listProjects().find((p) => p.logline.includes('综艺节目'))
  const projectId =
    existing?.id ??
    (
      await (async () => {
        const { createProject } = await import('./db')
        return createProject({
          title: '雨夜来客',
          logline: '一个被诬陷的刑警，用一档综艺节目洗清自己',
          style: 'real',
          episodeCount: 6,
          secondsPerEpisode: 60
        })
      })()
    ).id

  const project = getProject(projectId)!
  if (listEpisodes(projectId).length === 0) await run('script:outline', projectId, '生成分集大纲', { projectId })

  const first = listEpisodes(projectId)[0]
  if (!first) return
  if (!first.script.trim()) await run('script:episode', projectId, `生成第 ${first.idx} 集剧本`, { episodeId: first.id })

  const { listCharacters, listShotsByProject } = await import('./db')
  if (listCharacters(projectId).length === 0) {
    await run('character:extract', projectId, '从剧本提取角色', { episodeId: first.id })
  }
  for (const c of listCharacters(projectId).filter((x) => !x.refAssetId).slice(0, 3)) {
    await run('character:image', projectId, '生成角色设定图', { characterId: c.id, variants: '2' })
  }

  const ep = listEpisodes(projectId).find((e) => e.id === first.id)!
  if (listShotsByProject(projectId).length === 0) {
    await run('shot:breakdown', projectId, '生成分镜表', { episodeId: ep.id })
  }
  const shots = listShotsByProject(projectId).slice(0, 4)
  for (const s of shots) {
    await run('shot:keyframe', projectId, '生成关键帧', { shotId: s.id })
    await run('shot:video', projectId, '生成片段', { shotId: s.id })
  }
  // 纯文生：挑一个没有关键帧的镜头，验证「无首帧也能出片」
  const noFrame = listShotsByProject(projectId).find((s) => !s.keyframeAssetId)
  if (noFrame) {
    await run('shot:video', projectId, '生成片段（纯文生）', { shotId: noFrame.id })
    console.log('[demo] text-to-video shot', noFrame.idx)
  }

  await run('export:timeline', projectId, '导出时间线', { episodeId: ep.id })
  void project
}
