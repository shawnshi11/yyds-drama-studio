import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Btn, Chip, Icon, NumberInput, Seg } from '../components/ui'
import { ScriptTab } from './Script'
import { CastTab } from './Cast'
import { BoardTab } from './Board'
import { TimelineTab } from './Timeline'
import type { Job, Project, ProjectBundle, ProviderSettings, StyleId } from '../../../shared/types'
import type { ToastState } from '../App'

export type Tab = 'script' | 'cast' | 'board' | 'timeline'

const STYLE_LABEL: Record<StyleId, string> = { real: '写实', anime: '动漫', film: '胶片' }

export function ProjectPage({
  project,
  jobs,
  refreshProjects,
  flash
}: {
  project: Project
  jobs: Job[]
  refreshProjects: () => Promise<void>
  flash: (t: string, bad?: boolean) => void
}) {
  const [bundle, setBundle] = useState<ProjectBundle | null>(null)
  const [videoSettings, setVideoSettings] = useState<ProviderSettings['video'] | null>(null)
  const videoCap = videoSettings?.maxDuration ?? 0
  const [anchorOpen, setAnchorOpen] = useState(false)
  const [tab, setTab] = useState<Tab>('script')
  const [episodeId, setEpisodeId] = useState<string | null>(null)
  const pending = useRef<number | null>(null)

  const reload = useCallback(async () => {
    const b = await window.studio.projects.bundle(project.id)
    setBundle(b)
    setEpisodeId((cur) => cur ?? b.episodes[0]?.id ?? null)
    void refreshProjects()
  }, [project.id, refreshProjects])

  useEffect(() => {
    reload()
    window.studio.settings.get().then((s) => setVideoSettings(s.video))
  }, [reload])

  useEffect(() => {
    document.getElementById('main')?.scrollTo({ top: 0 })
  }, [tab])

  useEffect(() => {
    return window.studio.onDataChanged((pid) => {
      if (pid !== project.id) return
      if (pending.current) window.clearTimeout(pending.current)
      pending.current = window.setTimeout(() => reload(), 400)
    })
  }, [project.id, reload])

  const shotCount = bundle?.shots.length ?? 0
  const running = jobs.filter((j) => j.status === 'running' || j.status === 'queued')

  const saveStyle = async (style: StyleId) => {
    if (style === project.style) return
    await window.studio.projects.update(project.id, { style })
    await refreshProjects()
    flash(`画风已改为「${STYLE_LABEL[style]}」：只影响之后生成的角色图与关键帧`)
  }

  const saveDuration = async (seconds: number) => {
    if (seconds === project.secondsPerEpisode) return
    await window.studio.projects.update(project.id, { secondsPerEpisode: seconds })
    await refreshProjects()
    flash(`单集时长已改为 ${seconds} 秒：只影响之后重新生成的大纲 / 剧本 / 分镜`)
  }

  const setAnchor = async (assetId: string | null) => {
    await window.studio.projects.setStyleAnchor(project.id, assetId)
    await reload()
    flash(assetId ? '画风基准已设置：之后的关键帧都会要求画风与它一致' : '画风基准已清除')
  }

  const tabs = useMemo(
    () =>
      [
        { id: 'script' as Tab, label: '剧本', note: bundle ? `${bundle.episodes.length} 集` : '' },
        { id: 'cast' as Tab, label: '角色', note: bundle ? `${bundle.characters.length} 人` : '' },
        { id: 'board' as Tab, label: '分镜', note: shotCount ? `${shotCount} 镜` : '' },
        { id: 'timeline' as Tab, label: '时间线', note: '' }
      ],
    [bundle, shotCount]
  )

  if (!bundle) {
    return (
      <div className="wrap">
        <p className="hint">正在读取项目…</p>
      </div>
    )
  }

  return (
    <div className="wrap">
      <div className="hint" style={{ marginBottom: 2 }}>
        <b>{project.title}</b>
        <span className="faint">·</span>
        {project.logline}
        <span className="grow" />
        {running.length > 0 && (
          <Chip>
            <i className="spin" /> {running.length} 个任务在跑
          </Chip>
        )}
      </div>

      <div className="flexline" style={{ margin: '6px 0 8px' }}>
        <span className="muted" style={{ fontSize: 12 }}>
          画风
        </span>
        <Seg
          small
          value={project.style}
          options={[
            { id: 'real', label: '写实' },
            { id: 'anime', label: '动漫' },
            { id: 'film', label: '胶片' }
          ]}
          onChange={(v) => saveStyle(v as StyleId)}
        />
        <span className="numfield" style={{ marginLeft: 10 }}>
          <span className="muted" style={{ fontSize: 12 }}>
            画风基准
          </span>
          {(() => {
            const anchor = project.styleAnchorAssetId
              ? bundle.assets.find((a) => a.id === project.styleAnchorAssetId)
              : undefined
            return (
              <>
                {anchor ? (
                  <img
                    className="thumb"
                    src={anchor.url}
                    alt=""
                    style={{ width: 26, height: 46, cursor: 'default' }}
                    onClick={() => setAnchorOpen((v) => !v)}
                  />
                ) : (
                  <Btn size="sm" onClick={() => setAnchorOpen((v) => !v)}>
                    未设置
                  </Btn>
                )}
                {anchor && (
                  <Btn size="sm" variant="ghost" onClick={() => setAnchor(null)}>
                    清除
                  </Btn>
                )}
              </>
            )
          })()}
        </span>
        <span className="numfield" style={{ marginLeft: 10 }}>
          <span className="muted" style={{ fontSize: 12 }}>
            单集
          </span>
          <NumberInput
            value={project.secondsPerEpisode}
            min={8}
            max={90}
            unit="秒"
            width={50}
            presets={[30, 60, 90]}
            onChange={saveDuration}
          />
        </span>
      </div>

      {anchorOpen && (
        <div className="list" style={{ marginBottom: 10 }}>
          <div className="row" style={{ alignItems: 'flex-start' }}>
            <div className="who">
              <div className="name">
                <span className="txt">选一张画风基准</span>
              </div>
              <div className="sub">
                整部片子共用一个风格锚：之后生成的每张关键帧都会带上它，并要求画风与它一致（只取画风，不取其中的人物）。
                视频的画风由各自的首帧决定，所以先生成好关键帧。
              </div>
            </div>
            <div className="right">
              <Btn size="sm" variant="ghost" onClick={() => setAnchorOpen(false)}>
                收起
              </Btn>
            </div>
          </div>
          <div className="editor" style={{ borderTop: '1px solid var(--line-2)' }}>
            <div className="candidates">
              {bundle.assets
                .filter((a) => a.kind === 'image' && (a.ownerKind === 'character' || a.ownerKind === 'shot'))
                .sort((a, b) => b.createdAt - a.createdAt)
                .slice(0, 24)
                .map((a) => (
                  <div key={a.id} className="candidate">
                    <img
                      className={`thumb pick ${project.styleAnchorAssetId === a.id ? 'selected' : ''}`}
                      style={{ width: 78, height: 138 }}
                      src={a.url}
                      alt=""
                      onClick={() => setAnchor(a.id)}
                    />
                    <span>{project.styleAnchorAssetId === a.id ? '基准' : a.ownerKind === 'shot' ? '关键帧' : '角色图'}</span>
                  </div>
                ))}
            </div>
            {bundle.assets.filter((a) => a.kind === 'image').length === 0 && (
              <div className="faint" style={{ fontSize: 12 }}>
                还没有可选的图 —— 先生成几张角色图或关键帧。
              </div>
            )}
          </div>
        </div>
      )}

      <div className="tabs">
        {tabs.map((t) => (
          <button key={t.id} type="button" className={tab === t.id ? 'on' : ''} onClick={() => setTab(t.id)}>
            {t.label}
            {t.note ? <span className="faint" style={{ marginLeft: 6, fontWeight: 400 }}>{t.note}</span> : null}
          </button>
        ))}
      </div>

      {tab === 'script' && (
        <ScriptTab bundle={bundle} reload={reload} flash={flash} onGoBoard={() => setTab('board')} onPickEpisode={setEpisodeId} />
      )}
      {tab === 'cast' && <CastTab bundle={bundle} reload={reload} flash={flash} />}
      {tab === 'board' && (
        <BoardTab
          bundle={bundle}
          reload={reload}
          flash={flash}
          episodeId={episodeId}
          setEpisodeId={setEpisodeId}
          jobs={jobs}
          videoCap={videoCap}
          videoSettings={videoSettings}
        />
      )}
      {tab === 'timeline' && (
        <TimelineTab bundle={bundle} reload={reload} flash={flash} episodeId={episodeId} setEpisodeId={setEpisodeId} />
      )}
    </div>
  )
}
