import { useMemo, useState } from 'react'
import { Btn, Chip, Empty, Icon, JobStatus, Seg } from '../components/ui'
import { ago } from '../lib'
import type { Job, Project } from '../../../shared/types'

const TYPE_LABEL: Record<string, string> = {
  'script:outline': '分集大纲',
  'script:episode': '单集剧本',
  'character:extract': '提取角色',
  'character:image': '角色设定图',
  'shot:breakdown': '分镜表',
  'shot:keyframe': '关键帧',
  'shot:video': '镜头片段',
  'export:timeline': '导出'
}

export function JobsPage({
  jobs,
  projects,
  refresh,
  flash
}: {
  jobs: Job[]
  projects: Project[]
  refresh: () => void
  flash: (t: string, bad?: boolean) => void
}) {
  const titles = useMemo(() => new Map(projects.map((p) => [p.id, p.title])), [projects])
  const [filter, setFilter] = useState<'all' | 'active' | 'failed'>('all')
  const shown = useMemo(() => {
    if (filter === 'active') return jobs.filter((j) => j.status === 'running' || j.status === 'queued')
    if (filter === 'failed') return jobs.filter((j) => j.status === 'failed')
    return jobs
  }, [filter, jobs])

  const counts = {
    active: jobs.filter((j) => j.status === 'running' || j.status === 'queued').length,
    failed: jobs.filter((j) => j.status === 'failed').length
  }
  const cancelable = shown.filter((j) => j.status === 'queued' || j.status === 'running')

  const cancelOne = async (j: Job) => {
    await window.studio.jobs.cancel(j.id)
    refresh()
  }

  const removeOne = async (j: Job) => {
    const ok = confirm(
      `从列表里删掉这条任务记录？\n\n${j.label}${j.error ? `\n${j.error.slice(0, 100)}` : ''}\n\n只删记录，已经生成的素材不受影响。`
    )
    if (!ok) return
    try {
      await window.studio.jobs.remove(j.id)
      refresh()
      flash('任务已删除')
    } catch (e) {
      flash(e instanceof Error ? e.message : '删除失败', true)
    }
  }

  const cancelVisible = async () => {
    if (!cancelable.length) return
    if (shown.length > 1 && !confirm(`取消这 ${cancelable.length} 个任务？排队中的直接作废，正在跑的会立即中止（已经发出去的请求收不回来）。`)) return
    const n = await window.studio.jobs.cancelMany(cancelable.map((j) => j.id))
    refresh()
    flash(`已取消 ${n} 个任务`)
  }

  return (
    <div className="wrap">
      <p className="hint">
        所有生成都是一条可重试的任务：排队 → 运行 → 完成 / 失败。关掉窗口不会丢已经落盘的结果。
        <span className="grow" />
        <Seg
          small
          value={filter}
          options={[
            { id: 'all', label: `全部 ${jobs.length}` },
            { id: 'active', label: `进行中 ${counts.active}` },
            { id: 'failed', label: `失败 ${counts.failed}` }
          ]}
          onChange={(v) => setFilter(v as typeof filter)}
        />
        {cancelable.length > 0 && (
          <Btn variant="danger" onClick={cancelVisible}>
            <Icon name="x" size={13} /> 取消 {cancelable.length} 个
          </Btn>
        )}
        <Btn
          variant="ghost"
          onClick={async () => {
            await window.studio.jobs.clear()
            refresh()
            flash('已清除完成、失败与已取消的任务')
          }}
        >
          清除已结束
        </Btn>
      </p>

      <div className="list">
        {shown.length === 0 && <Empty>队列是空的。</Empty>}
        {shown.map((j) => (
          <div key={j.id} className="row">
            <Chip tone="sq">{TYPE_LABEL[j.type] ?? j.type}</Chip>
            <div className="who">
              <div className="name">
                <span className="txt">{j.label}</span>
              </div>
              <div className="sub">
                {j.status === 'failed' && j.error ? (
                  <span style={{ color: 'var(--red)' }}>{j.error}</span>
                ) : (
                  <>
                    {titles.get(j.projectId) ?? '未知项目'}
                    {' · '}
                    {j.status === 'running'
                      ? `已运行 ${Math.max(1, Math.round((Date.now() - j.updatedAt) / 60000))} 分钟`
                      : ago(j.updatedAt)}
                  </>
                )}
              </div>
            </div>
            <div className="right">
              <JobStatus status={j.status} error={j.error} />
              {j.status === 'queued' && (
                <Btn size="sm" variant="ghost" onClick={() => cancelOne(j)}>
                  取消
                </Btn>
              )}
              {j.status === 'running' && (
                <Btn size="sm" variant="danger" onClick={() => cancelOne(j)}>
                  <Icon name="x" size={12} /> 停止
                </Btn>
              )}
              {(j.status === 'failed' || j.status === 'done' || j.status === 'canceled') && (
                <Btn
                  size="sm"
                  variant="ghost"
                  onClick={async () => {
                    await window.studio.jobs.retry(j.id)
                    refresh()
                    flash('已重新排队')
                  }}
                >
                  <Icon name="refresh" size={13} /> 重跑
                </Btn>
              )}
              {j.status !== 'running' && (
                <Btn size="sm" variant="ghost" title="从列表里删掉（不影响已生成的素材）" onClick={() => void removeOne(j)}>
                  <Icon name="trash" size={13} />
                </Btn>
              )}
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}
