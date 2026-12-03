import { useState } from 'react'
import { Btn, Chip, Disc, Empty, Icon, NumberInput, Seg } from '../components/ui'
import { ago } from '../lib'
import type { Project, StyleId } from '../../../shared/types'
import type { ToastState } from '../App'

const STYLES: { id: StyleId; label: string; hint: string }[] = [
  { id: 'real', label: '写实', hint: '电影感实拍，冷调偏青' },
  { id: 'anime', label: '动漫', hint: '国漫厚涂，饱和度更高' },
  { id: 'film', label: '胶片', hint: '16mm 颗粒，暖黄高光' }
]

export function ProjectsPage({
  projects,
  refresh,
  onOpen,
  flash
}: {
  projects: Project[]
  refresh: () => Promise<void>
  onOpen: (id: string) => void
  flash: (t: string, bad?: boolean) => void
}) {
  const [creating, setCreating] = useState(false)
  const [logline, setLogline] = useState('')
  const [title, setTitle] = useState('')
  const [style, setStyle] = useState<StyleId>('real')
  const [episodes, setEpisodes] = useState(6)
  const [seconds, setSeconds] = useState(60)
  const [busy, setBusy] = useState(false)

  const reset = () => {
    setCreating(false)
    setLogline('')
    setTitle('')
    setStyle('real')
    setEpisodes(6)
    setSeconds(60)
  }

  const create = async () => {
    const text = logline.trim()
    if (!text) {
      flash('先写一句话创意', true)
      return
    }
    setBusy(true)
    try {
      const p = await window.studio.projects.create({
        title: (title.trim() || text.slice(0, 14)).replace(/\s+/g, ' '),
        logline: text,
        style,
        episodeCount: episodes,
        secondsPerEpisode: seconds
      })
      await window.studio.episodes.outline(p.id)
      await refresh()
      reset()
      onOpen(p.id)
    } catch (e) {
      flash(e instanceof Error ? e.message : '创建失败', true)
    } finally {
      setBusy(false)
    }
  }

  const remove = async (p: Project) => {
    if (!confirm(`删除「${p.title}」？项目数据与已生成的素材会一并删除，无法恢复。`)) return
    await window.studio.projects.remove(p.id)
    await refresh()
    flash('项目已删除')
  }

  const styleHint = STYLES.find((s) => s.id === style)?.hint ?? ''

  return (
    <div className="wrap">
      <p className="hint">
        每个项目是一棵树：<b>项目 → 分集 → 镜头</b>。剧本由语言模型写，角色与关键帧由图像模型定，镜头视频由视频模型出；
        全部素材与任务记录都存在本地。
        <span className="grow" />
        <Btn variant="primary" onClick={() => setCreating((v) => !v)}>
          <Icon name="plus" size={14} /> 新建项目
        </Btn>
      </p>

      <div className="list">
        {creating && (
          <div className="editor" style={{ borderTop: 0, background: 'var(--card)' }}>
            <div className="field">
              <label>一句话创意</label>
              <input
                autoFocus
                value={logline}
                placeholder="例：一个被诬陷的刑警，用一档综艺节目洗清自己"
                onChange={(e) => setLogline(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) create()
                }}
              />
            </div>
            <div className="grid2">
              <div className="field">
                <label>项目名（留空则取创意前 14 字）</label>
                <input value={title} placeholder="可选" onChange={(e) => setTitle(e.target.value)} />
              </div>
              <div className="field">
                <label>画风 · {styleHint}</label>
                <div>
                  <Seg value={style} options={STYLES.map((s) => ({ id: s.id, label: s.label }))} onChange={setStyle} />
                </div>
              </div>
            </div>
            <div className="grid2">
              <div className="field">
                <label>集数 · 1–40</label>
                <div>
                  <NumberInput
                    value={episodes}
                    min={1}
                    max={40}
                    unit="集"
                    presets={[3, 6, 12, 20]}
                    onChange={setEpisodes}
                  />
                </div>
              </div>
              <div className="field">
                <label>单集时长 · 8–90 秒</label>
                <div>
                  <NumberInput
                    value={seconds}
                    min={8}
                    max={90}
                    unit="秒"
                    presets={[30, 60, 90]}
                    onChange={setSeconds}
                  />
                </div>
              </div>
            </div>
            <div className="flexline">
              <Btn variant="primary" onClick={create} disabled={busy}>
                {busy ? <i className="spin" /> : <Icon name="spark" size={14} />}
                创建并生成大纲
              </Btn>
              <Btn variant="ghost" onClick={reset}>
                取消
              </Btn>
              <span className="faint" style={{ marginLeft: 'auto', fontSize: 11.5 }}>
                创建后会立刻排队「生成分集大纲」
              </span>
            </div>
          </div>
        )}

        {projects.length === 0 && !creating && (
          <Empty
            action={
              <Btn onClick={() => setCreating(true)}>
                <Icon name="plus" size={14} /> 新建第一个项目
              </Btn>
            }
          >
            还没有项目。写一句创意，剩下的交给模型。
          </Empty>
        )}

        {projects.map((p) => (
          <div key={p.id} className="row clickable" onClick={() => onOpen(p.id)}>
            <Disc>
              <Icon name="film" size={18} />
            </Disc>
            <div className="who">
              <div className="name">
                <span className="txt">{p.title}</span>
                <Chip tone="sq">{STYLES.find((s) => s.id === p.style)?.label}</Chip>
              </div>
              <div className="sub">
                {p.logline.length > 46 ? `${p.logline.slice(0, 46)}…` : p.logline}
              </div>
              <div className="sub" style={{ marginTop: 3 }}>
                {p.episodeMade ?? 0}/{p.episodeCount} 集 · {p.shotCount ?? 0} 个镜头 · {ago(p.updatedAt)}
              </div>
            </div>
            <div className="right">
              <button
                type="button"
                className="icon-btn"
                title="删除项目"
                onClick={(e) => {
                  e.stopPropagation()
                  remove(p)
                }}
              >
                <Icon name="trash" size={15} />
              </button>
              <span className="chev">
                <Icon name="chev" size={16} />
              </span>
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}
