import { useEffect, useMemo, useRef, useState } from 'react'
import { Btn, Chip, Empty, Icon, Seg, Toggle } from '../components/ui'
import { assetMap } from '../lib'
import { orderShots } from '../../../shared/video'
import { buildCues } from '../../../shared/subtitle'
import type { Episode, ProjectBundle } from '../../../shared/types'

export function TimelineTab({
  bundle,
  reload,
  flash,
  episodeId,
  setEpisodeId
}: {
  bundle: ProjectBundle
  reload: () => Promise<void>
  flash: (t: string, bad?: boolean) => void
  episodeId: string | null
  setEpisodeId: (id: string) => void
}) {
  const assets = useMemo(() => assetMap(bundle.assets), [bundle.assets])
  const episode: Episode | undefined = bundle.episodes.find((e) => e.id === episodeId) ?? bundle.episodes[0]
  const [scope, setScope] = useState<'episode' | 'all'>('episode')
  const [subtitles, setSubtitles] = useState(true)
  const [voiceover, setVoiceover] = useState(false)
  const audioRef = useRef<HTMLInputElement | null>(null)
  const [cursor, setCursor] = useState(0)
  const [autoplay, setAutoplay] = useState(true)
  const videoRef = useRef<HTMLVideoElement | null>(null)

  const clips = useMemo(() => {
    // same order the export uses: episode index, then shot index — never "when it was generated"
    const pool = orderShots(
      bundle.shots
        .filter((s) => (scope === 'all' ? true : s.episodeId === episode?.id))
        .filter((s) => s.videoAssetId),
      bundle.episodes
    )
    return pool
      .map((s) => {
        const asset = s.videoAssetId ? assets.get(s.videoAssetId) : undefined
        return asset ? { shot: s, asset } : null
      })
      .filter((x): x is { shot: (typeof pool)[number]; asset: NonNullable<ReturnType<typeof assets.get>> } => Boolean(x))
  }, [assets, bundle.shots, bundle.episodes, episode?.id, scope])

  const exports = bundle.assets.filter((a) => a.ownerKind === 'export').sort((a, b) => b.createdAt - a.createdAt)
  // the same cue builder the exporter uses, so this count is not a guess
  const cueCount = useMemo(
    () => buildCues(clips.map((c) => ({ dialogue: c.shot.dialogue, duration: c.shot.duration }))).length,
    [clips]
  )
  const current = clips[Math.min(cursor, Math.max(0, clips.length - 1))]

  useEffect(() => {
    setCursor(0)
  }, [scope, episode?.id])

  useEffect(() => {
    return window.studio.onExportDone((p) => {
      if (p.projectId !== bundle.project.id) return
      const name = p.path.split('/').pop()
      flash(
        p.burnedSkipped
          ? `已导出 ${p.segments} 段：${name}（这台机器的 ffmpeg 没有 libass，字幕只写进了 .srt，没烧进画面）`
          : p.cues
            ? `已导出 ${p.segments} 段、${p.cues} 条字幕：${name}${p.srt ? ' ＋ 同名 .srt' : ''}`
            : `已导出 ${p.segments} 段：${name}`,
        Boolean(p.burnedSkipped)
      )
      reload()
    })
  }, [bundle.project.id, flash, reload])

  const onEnded = () => {
    if (!autoplay) return
    if (cursor < clips.length - 1) {
      setCursor(cursor + 1)
      window.setTimeout(() => videoRef.current?.play().catch(() => undefined), 60)
    }
  }

  const playFrom = (i: number) => {
    setCursor(i)
    window.setTimeout(() => videoRef.current?.play().catch(() => undefined), 60)
  }

  const reveal = async (target: string | undefined) => {
    if (!target) return
    const r = await window.studio.reveal(target)
    if (!r.ok) flash(`文件已经不在了：${r.abs}`, true)
  }

  const play = async (target: string) => {
    const r = await window.studio.openFile(target)
    if (!r.ok) flash(r.error ?? `打不开：${r.abs}`, true)
  }

  const pickBgm = async (file: File | undefined) => {
    if (!file) return
    const dataUrl = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(String(reader.result))
      reader.onerror = () => reject(new Error('读不了这个文件'))
      reader.readAsDataURL(file)
    })
    try {
      await window.studio.projects.setBgm(bundle.project.id, { name: file.name, dataUrl })
      await reload()
      flash(`背景音乐已设为 ${file.name}（导出时循环铺底）`)
    } catch (e) {
      flash(e instanceof Error ? e.message : '设置失败', true)
    }
  }

  const exportNow = async () => {
    await window.studio.exporter.timeline(
      bundle.project.id,
      scope === 'episode' ? episode?.id : undefined,
      subtitles,
      voiceover
    )
    flash(subtitles ? '已排队导出（带台词字幕），完成后会提示' : '已排队导出（不带字幕），完成后会提示')
  }

  if (bundle.episodes.length === 0) {
    return (
      <div className="list">
        <Empty>还没有分集与镜头。</Empty>
      </div>
    )
  }

  return (
    <>
      <p className="hint">
        按分镜顺序连起来看一遍。<b>连播</b>打开后一段放完自动接下一段；缺片段的镜头会留空，导出时会跳过。
        <span className="grow" />
        <Btn onClick={() => reveal(current?.asset.path)} disabled={!current}>
          <Icon name="folder" size={14} /> 在 Finder 中显示
        </Btn>
        <span className="numfield" style={{ gap: 6 }} title="导出时循环铺底，音量 0.35">
          <span className="muted" style={{ fontSize: 11.5 }}>背景音乐</span>
          {bundle.project.bgm ? (
            <>
              <span className="faint mono" style={{ fontSize: 10.5 }}>
                {bundle.project.bgm.split('/').pop()}
              </span>
              <Btn
                size="sm"
                variant="ghost"
                onClick={async () => {
                  await window.studio.projects.setBgm(bundle.project.id, null)
                  await reload()
                  flash('背景音乐已清除')
                }}
              >
                清除
              </Btn>
            </>
          ) : (
            <Btn size="sm" onClick={() => audioRef.current?.click()}>
              选择文件
            </Btn>
          )}
        </span>
        <span
          className="numfield"
          style={{ gap: 6 }}
          title="默认关：台词由视频模型连人声与环境音一起出（口型对得上）。打开则改用 TTS 逐句合成，盖掉视频自带的声音"
        >
          <span className="muted" style={{ fontSize: 11.5 }}>TTS 配音</span>
          <Toggle on={voiceover} onChange={setVoiceover} />
        </span>
        <span className="numfield" style={{ gap: 6 }} title="关闭后裸拼片段，不写字幕文件">
          <span className="muted" style={{ fontSize: 11.5 }}>
            台词字幕{cueCount > 0 ? ` · ${cueCount} 条` : ''}
          </span>
          <Toggle on={subtitles} onChange={setSubtitles} />
        </span>
        <Btn variant="primary" onClick={exportNow} disabled={clips.length === 0}>
          <Icon name="download" size={14} /> 导出{scope === 'all' ? '整部' : '本集'}
        </Btn>
      </p>

      <div className="flexline" style={{ marginBottom: 12 }}>
        <Seg
          small
          value={scope}
          options={[
            { id: 'episode', label: '本集' },
            { id: 'all', label: '整部' }
          ]}
          onChange={(v) => setScope(v as 'episode' | 'all')}
        />
        {scope === 'episode' && (
          <Seg
            small
            value={episode?.id ?? ''}
            options={bundle.episodes.map((e) => ({ id: e.id, label: `第 ${e.idx} 集` }))}
            onChange={setEpisodeId}
          />
        )}
        <span className="flexline" style={{ marginLeft: 'auto' }}>
          <span className="muted" style={{ fontSize: 12 }}>
            连播
          </span>
          <Toggle on={autoplay} onChange={setAutoplay} />
        </span>
      </div>

      {clips.length === 0 ? (
        <div className="list">
          <Empty>还没有片段。去「分镜」里给镜头出片，这里就能连着看。</Empty>
        </div>
      ) : (
        <div className="player">
          <div>
            <video
              ref={videoRef}
              key={current?.asset.id}
              src={current?.asset.url}
              controls
              playsInline
              onEnded={onEnded}
              poster={current ? assets.get(current.shot.keyframeAssetId ?? '')?.url : undefined}
            />
            <div className="flexline" style={{ marginTop: 8, fontSize: 11.5 }}>
              <Chip tone="accent">
                {scope === 'all' ? '整部' : `第 ${episode?.idx} 集`} · 镜 {current?.shot.idx}
              </Chip>
              <span className="faint">
                {cursor + 1} / {clips.length} · {current?.shot.duration}s
              </span>
            </div>
          </div>

          <div>
            <div className="timeline">
              {clips.map((c, i) => (
                <div
                  key={c.asset.id}
                  className={`clip ${i === cursor ? 'on' : ''}`}
                  onClick={() => playFrom(i)}
                  title={c.shot.scene}
                >
                  <div className="frame">
                    {assets.get(c.shot.keyframeAssetId ?? '') ? (
                      <img src={assets.get(c.shot.keyframeAssetId ?? '')!.url} alt="" />
                    ) : (
                      <video src={c.asset.url} muted preload="metadata" />
                    )}
                  </div>
                  <div className="meta">
                    <span>#{c.shot.idx}</span>
                    <span>{c.shot.duration}s</span>
                  </div>
                </div>
              ))}
            </div>

            {exports.length > 0 && (
              <>
                <div className="section-title" style={{ marginTop: 14 }}>导出记录</div>
                <div className="list">
                  {exports.map((e) => (
                    <div key={e.id} className="row">
                      <Icon name="download" size={16} />
                      <div className="who">
                        <div className="name">
                          <span className="txt">{e.path.split('/').pop()}</span>
                        </div>
                        <div className="sub mono">{e.path}</div>
                      </div>
                      <div className="right">
                        <Btn size="sm" onClick={() => play(e.path)}>
                          <Icon name="play" size={12} /> 播放
                        </Btn>
                        <Btn size="sm" variant="ghost" onClick={() => reveal(e.path)}>
                          <Icon name="folder" size={13} /> 在 Finder 中显示
                        </Btn>
                      </div>
                    </div>
                  ))}
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </>
  )
}
