import { useMemo, useRef, useState } from 'react'
import { Btn, Chip, Empty, Icon, Seg } from '../components/ui'
import { assetMap, refCountFor } from '../lib'
import { coverage, parseScriptLines } from '../../../shared/script'
import { matchCast, planVideo, resolveDialect, taskLabel, type VideoPlan } from '../../../shared/video'
import type { Asset, Character, Episode, Job, ProjectBundle, ProviderSettings, Shot } from '../../../shared/types'

export function BoardTab({
  bundle,
  reload,
  flash,
  episodeId,
  setEpisodeId,
  jobs,
  videoCap,
  videoSettings
}: {
  bundle: ProjectBundle
  reload: () => Promise<void>
  flash: (t: string, bad?: boolean) => void
  episodeId: string | null
  setEpisodeId: (id: string) => void
  jobs: Job[]
  /** 0 = 不限制 */
  videoCap: number
  /** 决定「这一镜会怎么发」的那份设置；没读到之前按通用协议算 */
  videoSettings: ProviderSettings['video'] | null
}) {
  const [open, setOpen] = useState<string | null>(null)
  const [draft, setDraft] = useState<Record<string, Partial<Shot>>>({})
  const [busy, setBusy] = useState<string | null>(null)
  const [picker, setPicker] = useState<string | null>(null)
  const [uploadFor, setUploadFor] = useState<string | null>(null)
  const fileRef = useRef<HTMLInputElement | null>(null)
  const assets = useMemo(() => assetMap(bundle.assets), [bundle.assets])

  const episode: Episode | undefined = bundle.episodes.find((e) => e.id === episodeId) ?? bundle.episodes[0]
  const shots = useMemo(
    () => bundle.shots.filter((s) => s.episodeId === episode?.id).sort((a, b) => a.idx - b.idx),
    [bundle.shots, episode?.id]
  )
  const scriptLines = useMemo(() => parseScriptLines(episode?.script ?? ''), [episode?.script])
  const avatarOf = (c: Character): string | undefined => {
    const images = (c.candidates ?? []).filter((a) => a.kind === 'image')
    const picked = c.refAssetId ? images.find((a) => a.id === c.refAssetId) : undefined
    return (picked ?? images[0])?.url
  }
  /** null = never bound: keep showing what the guess would be, so a first click refines instead of resets */
  const castOf = (shot: Shot): Character[] => {
    if (shot.cast === null) return matchCast(shot.scene, bundle.characters)
    const byId = new Map(bundle.characters.map((c) => [c.id, c]))
    return shot.cast.map((id) => byId.get(id)).filter((c): c is Character => Boolean(c))
  }
  const toggleCast = async (shot: Shot, charId: string) => {
    const current = shot.cast === null ? castOf(shot).map((c) => c.id) : shot.cast
    const next = current.includes(charId) ? current.filter((id) => id !== charId) : [...current, charId]
    await window.studio.shots.update(shot.id, { cast: next })
    await reload()
  }
  const refVideosOf = (shotId: string): Asset[] =>
    bundle.assets.filter((a) => a.ownerKind === 'shot-ref' && a.ownerId === shotId)
  /** the same judgement the main process makes, so the row cannot promise something else */
  const planFor = (shot: Shot): VideoPlan =>
    planVideo({
      dialect: resolveDialect(videoSettings?.protocol, videoSettings?.model ?? ''),
      hasKeyframe: Boolean(shot.keyframeAssetId),
      refCount: refCountFor(matchCast(shot.scene, bundle.characters)),
      refVideoCount: refVideosOf(shot.id).length,
      requestedDuration: shot.duration,
      cap: videoSettings?.maxDuration ?? videoCap
    })
  /** clips this project already made — candidates for "make this shot look like that one" */
  const clipChoices = useMemo(
    () =>
      bundle.assets
        .filter((a) => a.kind === 'video' && (a.ownerKind === 'shot-video' || a.ownerKind === 'export'))
        .sort((a, b) => b.createdAt - a.createdAt)
        .slice(0, 24),
    [bundle.assets]
  )
  const cov = useMemo(() => coverage(shots, scriptLines), [shots, scriptLines])
  const failedShotIds = useMemo(() => {
    const set = new Set<string>()
    jobs
      .filter((j) => j.status === 'failed' && (j.type === 'shot:keyframe' || j.type === 'shot:video'))
      .forEach((j) => {
        const id = j.payload?.shotId
        if (typeof id === 'string') set.add(id)
      })
    return set
  }, [jobs])

  const runningShotIds = useMemo(() => {
    const set = new Set<string>()
    jobs
      .filter((j) => (j.status === 'running' || j.status === 'queued') && (j.type === 'shot:keyframe' || j.type === 'shot:video' || j.type === 'shot:breakdown'))
      .forEach((j) => {
        const id = j.payload?.shotId
        if (typeof id === 'string') set.add(id)
      })
    return set
  }, [jobs])

  const start = async (ep: Episode) => {
    if (shots.length > 0) {
      const keep = shots.filter((s) => s.keyframeAssetId || s.videoAssetId).length
      const ok = confirm(
        `重拆分镜会替换第 ${ep.idx} 集现有的 ${shots.length} 个镜头。\n\n` +
          `能按台词对上的旧关键帧/片段会保留（现在有 ${keep} 个带素材），对不上的会连同文件一起删除。\n\n继续？`
      )
      if (!ok) return
    }
    await window.studio.shots.breakdown(bundle.project.id, ep.id)
    flash('正在把这一集拆成分镜')
  }

  const keyframeAll = async () => {
    const list = shots.filter((s) => !s.keyframeAssetId).map((s) => s.id)
    if (!list.length) {
      flash('所有镜头都有关键帧了')
      return
    }
    await window.studio.shots.keyframes(bundle.project.id, list)
    flash(`${list.length} 个关键帧已排队`)
  }

  const videoAll = async () => {
    const list = shots.filter((s) => !s.videoAssetId).map((s) => s.id)
    if (!list.length) {
      flash('所有镜头都有片段了')
      return
    }
    await window.studio.shots.videos(bundle.project.id, list)
    flash(`${list.length} 个片段已排队`)
  }

  const retryFailed = async () => {
    const ids = shots.filter((s) => failedShotIds.has(s.id)).map((s) => s.id)
    if (!ids.length) {
      flash('没有失败的镜头')
      return
    }
    for (const id of ids) {
      const shot = shots.find((s) => s.id === id)!
      await window.studio.shots.video(bundle.project.id, id)
      if (!shot.keyframeAssetId) await window.studio.shots.keyframe(bundle.project.id, id)
    }
    flash(`重跑 ${ids.length} 个失败镜头`)
  }

  const attachRefVideo = async (shotId: string, assetId: string) => {
    try {
      await window.studio.shots.pickRefVideo(bundle.project.id, shotId, assetId)
      await reload()
      flash('参考视频已加上')
    } catch (e) {
      flash(e instanceof Error ? e.message : '加不上', true)
    }
  }

  const removeRefVideo = async (assetId: string) => {
    await window.studio.shots.removeRefVideo(assetId)
    await reload()
  }

  const setTake = async (shot: Shot, assetId: string) => {
    if (shot.videoAssetId === assetId) return
    await window.studio.shots.update(shot.id, { videoAssetId: assetId })
    await reload()
    flash('已切换这一镜的成片版本')
  }

  const onRefFile = async (file: File | undefined) => {
    const shotId = uploadFor
    setUploadFor(null)
    if (!file || !shotId) return
    const dataUrl = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(String(reader.result))
      reader.onerror = () => reject(new Error('读不了这个文件'))
      reader.readAsDataURL(file)
    })
    try {
      await window.studio.shots.uploadRefVideo(bundle.project.id, shotId, { name: file.name, dataUrl })
      await reload()
      flash('参考视频已加上')
    } catch (e) {
      flash(e instanceof Error ? e.message : '上传失败', true)
    }
  }

  const genOne = async (shot: Shot, what: 'keyframe' | 'video') => {
    setBusy(shot.id + what)
    try {
      await window.studio.shots[what](bundle.project.id, shot.id)
    } finally {
      setBusy(null)
    }
  }

  const save = async (shot: Shot) => {
    await window.studio.shots.update(shot.id, draft[shot.id] ?? {})
    setDraft({})
    await reload()
    flash('镜头已更新')
  }

  if (bundle.episodes.length === 0) {
    return (
      <div className="list">
        <Empty>先有剧本和分集，才能拆镜头。</Empty>
      </div>
    )
  }

  const val = (shot: Shot) => ({
    continuity: (draft[shot.id]?.continuity ?? shot.continuity) as string,
    direction: (draft[shot.id]?.direction ?? shot.direction) as string,
    scene: (draft[shot.id]?.scene ?? shot.scene) as string,
    camera: (draft[shot.id]?.camera ?? shot.camera) as string,
    dialogue: (draft[shot.id]?.dialogue ?? shot.dialogue) as string,
    duration: (draft[shot.id]?.duration ?? shot.duration) as number
  })
  const isDirty = (shot: Shot) => draft[shot.id] !== undefined

  return (
    <>
      <p className="hint">
        一集一张分镜表。每一镜都有<b>画面 · 镜头语言 · 台词 · 时长</b>，关键帧和片段都挂在行上，可以单镜重跑。
        出片段时会带上这一镜<b>出场人物的外观与参考图</b>（有首帧就以首帧为第一帧）。
        <span className="grow" />
        <Btn onClick={() => episode && start(episode)}>
          <Icon name="board" size={14} /> {shots.length ? '重拆分镜' : '生成分镜表'}
        </Btn>
        <Btn onClick={keyframeAll} disabled={!shots.length}>
          <Icon name="image" size={14} /> 全部关键帧
        </Btn>
        <Btn variant="primary" onClick={videoAll} disabled={!shots.length}>
          <Icon name="video" size={14} /> 全部片段
        </Btn>
        {failedShotIds.size > 0 && (
          <Btn variant="danger" onClick={retryFailed}>
            重跑失败 {failedShotIds.size}
          </Btn>
        )}
      </p>

      <div className="flexline" style={{ marginBottom: 10 }}>
        <Seg
          small
          value={episode?.id ?? ''}
          options={bundle.episodes.map((e) => ({ id: e.id, label: `第 ${e.idx} 集` }))}
          onChange={(id) => {
            setEpisodeId(id)
            setOpen(null)
          }}
        />
        <span className="faint" style={{ fontSize: 11.5 }}>
          {shots.length} 个镜头 · 预计 {shots.reduce((n, s) => n + s.duration, 0)} 秒
        </span>
        {cov.total > 0 && (
          <span title={cov.missing.length ? `缺这些台词：\n${cov.missing.map((l) => `${l.speaker}：${l.text}`).join('\n')}` : '剧本台词全部进了分镜'}>
            <Chip tone={cov.missing.length ? 'amber' : 'green'} dot={cov.missing.length ? 'amber' : 'green'}>
              剧本覆盖 {cov.covered}/{cov.total}
              {cov.missing.length ? ` · 缺 ${cov.missing.length} 句` : ''}
            </Chip>
          </span>
        )}
      </div>

      {bundle.scenes.length > 0 && (
        <div className="flexline" style={{ marginBottom: 10, flexWrap: 'wrap', gap: 8 }}>
          <span className="muted" style={{ fontSize: 11.5 }} title="同一场戏的关键帧都以这张定场图为第一张参考图，布景/光向不会再各拍各的">
            场景
          </span>
          {bundle.scenes.map((sc) => {
            const img = sc.assetId ? assets.get(sc.assetId) : undefined
            const inScene = shots.filter((s) => s.sceneId === sc.id).length
            return (
              <span key={sc.id} className="cast-pill" title={sc.name}>
                {img ? <img src={img.url} alt="" /> : <span className="cast-initial">{sc.name.slice(0, 1)}</span>}
                {sc.name}
                <span className="faint" style={{ fontSize: 10 }}>{inScene} 镜</span>
                <Btn
                  size="sm"
                  variant="ghost"
                  title="定场图：这个站位的布景与光向"
                  onClick={async () => {
                    await window.studio.scenes.images(bundle.project.id, sc.id)
                    flash(`${sc.name} 的定场图已排队`)
                  }}
                >
                  {img ? '布景↻' : '布景'}
                </Btn>
                <Btn
                  size="sm"
                  variant="ghost"
                  title="双人主镜：反打镜照它锁两人的相对站位与背景"
                  onClick={async () => {
                    await window.studio.scenes.master(bundle.project.id, sc.id)
                    flash(`${sc.name} 的主镜已排队`)
                  }}
                >
                  {sc.masterAssetId ? '主镜↻' : '主镜'}
                </Btn>
              </span>
            )
          })}
        </div>
      )}

      <div className="list">
        {shots.length === 0 && (
          <Empty action={<Btn variant="primary" onClick={() => episode && start(episode)}>生成分镜表</Btn>}>
            这一集还没有镜头。模型会把剧本拆成 4–8 秒一镜的分镜表。
          </Empty>
        )}

        {shots.map((shot) => {
          const isOpen = open === shot.id
          const keyframe = shot.keyframeAssetId ? assets.get(shot.keyframeAssetId) : undefined
          const video = shot.videoAssetId ? assets.get(shot.videoAssetId) : undefined
          const v = val(shot)
          const busyHere = runningShotIds.has(shot.id)
          return (
            <div key={shot.id}>
              <div className="row clickable top" onClick={() => setOpen(isOpen ? null : shot.id)}>
                <Chip tone="sq">{String(shot.idx).padStart(2, '0')}</Chip>
                {keyframe ? (
                  <img
                    className="thumb portrait"
                    src={keyframe.url}
                    alt=""
                    title={keyframe.note ? `参考图未用：${keyframe.note}` : undefined}
                  />
                ) : (
                  <div className="thumb portrait" style={{ display: 'grid', placeItems: 'center', color: 'var(--faint)' }}>
                    <Icon name="image" size={16} />
                  </div>
                )}
                <div className="who" style={{ paddingTop: 2 }}>
                  <div className="sub wrap" style={{ color: 'var(--fg)', fontSize: 12.5 }}>
                    {shot.scene}
                  </div>
                  <div className="sub" style={{ marginTop: 5 }}>
                    {shot.camera} · {shot.duration}s
                    {shot.dialogue ? ` · 「${shot.dialogue.slice(0, 26)}${shot.dialogue.length > 26 ? '…' : ''}」` : ''}
                  </div>
                  <div className="flexline" style={{ marginTop: 6 }}>
                    {shot.cast === null ? (
                      <span
                        className="faint"
                        style={{ fontSize: 10.5 }}
                        title="还没手动绑过：出片时按画面描述里的名字推断。展开后点一下角色就变成显式绑定"
                      >
                        按名字推断{castOf(shot).length ? `：${castOf(shot).map((c) => c.name).join('、')}` : '：无人'}
                      </span>
                    ) : castOf(shot).length === 0 ? (
                      <Chip>空镜 · 无人物</Chip>
                    ) : (
                      castOf(shot).map((c) => (
                        <span key={c.id} className="cast-pill" title={`${c.name} · 参考图会随请求发出`}>
                          {avatarOf(c) ? (
                            <img src={avatarOf(c)} alt="" />
                          ) : (
                            <span className="cast-initial">{c.name.slice(0, 1)}</span>
                          )}
                          {c.name}
                        </span>
                      ))
                    )}
                    {busyHere ? (
                      <Chip>
                        <i className="spin" /> 生成中
                      </Chip>
                    ) : failedShotIds.has(shot.id) ? (
                      <Chip tone="red" dot="red">失败</Chip>
                    ) : null}
                    {video ? (
                      <Chip tone="green" dot="green">
                        片段就绪{video && !shot.keyframeAssetId ? ' · 无首帧' : ''}
                      </Chip>
                    ) : keyframe ? (
                      <Chip tone="amber">只有关键帧</Chip>
                    ) : (
                      <Chip>纯文生 · 无首帧</Chip>
                    )}
                    {videoSettings ? (
                      (() => {
                        const plan = planFor(shot)
                        return (
                          <>
                            <Chip>
                              {taskLabel(plan.task)}
                              {plan.dialect === 'omni' ? ` · ${videoSettings.resolution}` : ''}
                            </Chip>
                            {plan.images > 0 && <Chip>图 {plan.images}</Chip>}
                            {plan.videos > 0 && <Chip>参考视频 {plan.videos}</Chip>}
                            {plan.notes.length > 0 && (
                              <span title={plan.notes.join('\n')}>
                                <Chip tone="amber">{plan.notes.length} 项已调整</Chip>
                              </span>
                            )}
                          </>
                        )
                      })()
                    ) : (
                      videoCap > 0 &&
                      shot.duration > videoCap && <Chip tone="amber">超上限 · 按 {videoCap}s 生成</Chip>
                    )}
                    {video && (
                      <span
                        className="faint mono"
                        style={{ fontSize: 10.5, color: video.note ? 'var(--amber)' : undefined }}
                        title={video.note}
                      >
                        {video.note ? `${video.model} · ${video.note}` : video.model}
                      </span>
                    )}
                  </div>
                </div>
                <div className="right" style={{ alignSelf: 'center' }}>
                  <Btn
                    size="sm"
                    onClick={() => genOne(shot, 'keyframe')}
                    disabled={busy === shot.id + 'keyframe' || busyHere}
                  >
                    {keyframe ? '重出帧' : '关键帧'}
                  </Btn>
                  <Btn
                    size="sm"
                    variant="primary"
                    onClick={() => genOne(shot, 'video')}
                    disabled={busy === shot.id + 'video' || busyHere}
                  >
                    {video ? '重出片' : '出片段'}
                  </Btn>
                  <span className="chev" style={{ transform: isOpen ? 'rotate(90deg)' : undefined, transition: 'transform .15s' }}>
                    <Icon name="chev" size={16} />
                  </span>
                </div>
              </div>

              {isOpen && (
                <div className="editor">
                  <div className="field">
                    <label>画面（会被拼进生图与生视频的提示词）</label>
                    <textarea
                      rows={3}
                      value={v.scene}
                      onChange={(e) => setDraft((d) => ({ ...d, [shot.id]: { ...d[shot.id], scene: e.target.value } }))}
                    />
                  </div>
                  <div className="grid2">
                    <div className="field">
                      <label>镜头语言</label>
                      <input
                        value={v.camera}
                        onChange={(e) => setDraft((d) => ({ ...d, [shot.id]: { ...d[shot.id], camera: e.target.value } }))}
                      />
                    </div>
                    <div className="field">
                      <label>
                        时长（秒）{videoCap > 0 && v.duration > videoCap ? ` · 超过上限，按 ${videoCap}s 生成` : ''}
                      </label>
                      <input
                        type="number"
                        min={2}
                        max={15}
                        value={v.duration}
                        onChange={(e) =>
                          setDraft((d) => ({ ...d, [shot.id]: { ...d[shot.id], duration: Number(e.target.value) } }))
                        }
                      />
                    </div>
                  </div>
                  <div className="field">
                    <label>台词</label>
                    <input
                      value={v.dialogue}
                      onChange={(e) => setDraft((d) => ({ ...d, [shot.id]: { ...d[shot.id], dialogue: e.target.value } }))}
                    />
                  </div>

                  <div className="field">
                    <label>动作接点 · 这一镜从上一镜的什么接过来</label>
                    <input
                      value={v.continuity ?? shot.continuity}
                      onChange={(e) => setDraft((d) => ({ ...d, [shot.id]: { ...d[shot.id], continuity: e.target.value } }))}
                      placeholder="例：接他递出的机票 / 接她抬手的动作"
                    />
                  </div>

                  <div className="field">
                    <label>站位与朝向（切镜不跳轴靠它）</label>
                    <input
                      value={v.direction ?? shot.direction}
                      onChange={(e) => setDraft((d) => ({ ...d, [shot.id]: { ...d[shot.id], direction: e.target.value } }))}
                      placeholder="例：蔺行在左 · 乔艺在右 · 对视"
                    />
                  </div>

                  <div className="field">
                    <label>所属场景 · 决定这一镜的布景与光向</label>
                    <div className="flexline">
                      {(() => {
                        const sc = bundle.scenes.find((x) => x.id === shot.sceneId)
                        const img = sc?.assetId ? assets.get(sc.assetId) : undefined
                        if (!sc) return <span className="faint" style={{ fontSize: 11.5 }}>未绑定（重拆分镜后由模型按【场景】头绑定）</span>
                        return (
                          <span className="cast-pill" title={sc.name}>
                            {img ? <img src={img.url} alt="" /> : <span className="cast-initial">{sc.name.slice(0, 1)}</span>}
                            {sc.name}
                            <span className="faint" style={{ fontSize: 10 }}>{img ? '已定场' : '还没有定场图'}</span>
                          </span>
                        )
                      })()}
                    </div>
                  </div>

                  <div className="field">
                    <label>
                      出场人物
                      {shot.cast === null
                        ? ' · 还没绑过，出片时按画面描述里的名字推断'
                        : shot.cast.length === 0
                          ? ' · 空镜'
                          : ` · ${shot.cast.length} 人（顺序就是参考图顺序）`}
                    </label>
                    <div className="flexline" style={{ flexWrap: 'wrap', gap: 6 }}>
                      {bundle.characters.map((c) => {
                        const on = castOf(shot).some((x) => x.id === c.id)
                        return (
                          <button
                            key={c.id}
                            type="button"
                            className={on ? 'cast-pill on' : 'cast-pill'}
                            onClick={() => void toggleCast(shot, c.id)}
                            title={on ? '点一下从这一镜移除' : '点一下让这一镜出现该角色'}
                          >
                            {avatarOf(c) ? (
                              <img src={avatarOf(c)} alt="" />
                            ) : (
                              <span className="cast-initial">{c.name.slice(0, 1)}</span>
                            )}
                            {c.name}
                          </button>
                        )
                      })}
                      {bundle.characters.length === 0 && (
                        <span className="faint" style={{ fontSize: 11.5 }}>
                          还没有角色，先去「角色」页提取。
                        </span>
                      )}
                    </div>
                    <div className="faint" style={{ fontSize: 11, marginTop: 4 }}>
                      参考图按这里的人物顺序发；omni 要够 3 张参考图才按参考图生成，1–2 张只会发首帧。
                    </div>
                  </div>

                  <div className="field">
                    <label>
                      参考视频 · 最多 3 条
                      {planFor(shot).dialect === 'omni'
                        ? '（omni 只取其中的运镜、节奏与画面质感）'
                        : '（当前按通用协议发，参考视频不会随请求发出）'}
                    </label>
                    <div className="flexline" style={{ flexWrap: 'wrap', gap: 8 }}>
                      {refVideosOf(shot.id).map((a) => (
                        <span key={a.id} className="flexline" style={{ alignItems: 'center', gap: 6 }}>
                          <video
                            src={a.url}
                            muted
                            style={{ width: 96, height: 54, objectFit: 'cover', borderRadius: 8, border: '1px solid var(--line)' }}
                          />
                          <span className="faint" style={{ fontSize: 10.5, maxWidth: 110 }} title={a.prompt}>
                            {a.prompt}
                          </span>
                          <Btn size="sm" onClick={() => removeRefVideo(a.id)}>
                            <Icon name="trash" size={13} />
                          </Btn>
                        </span>
                      ))}
                      {refVideosOf(shot.id).length < 3 && (
                        <>
                          <Btn
                            size="sm"
                            onClick={() => {
                              setUploadFor(shot.id)
                              fileRef.current?.click()
                            }}
                          >
                            <Icon name="plus" size={13} /> 上传
                          </Btn>
                          <Btn size="sm" onClick={() => setPicker(picker === shot.id ? null : shot.id)}>
                            从已有片段挑
                          </Btn>
                        </>
                      )}
                    </div>
                    {picker === shot.id && (
                      <div className="list" style={{ marginTop: 8 }}>
                        {clipChoices.length === 0 && <Empty>这个项目还没有生成过片段。</Empty>}
                        {clipChoices.map((a) => {
                          const owner = bundle.shots.find((s) => s.id === a.ownerId)
                          const ownerEp = bundle.episodes.find((e) => e.id === owner?.episodeId)
                          return (
                            <div
                              key={a.id}
                              className="row clickable"
                              onClick={() => {
                                setPicker(null)
                                void attachRefVideo(shot.id, a.id)
                              }}
                            >
                              <Icon name="video" size={15} />
                              <div className="who">
                                <div className="name">
                                  <span className="txt">
                                    {owner
                                      ? `第 ${ownerEp?.idx ?? '?'} 集 #${String(owner.idx).padStart(2, '0')}`
                                      : '整集导出'}
                                  </span>
                                </div>
                                <div className="sub mono">{a.path.split('/').pop()}</div>
                              </div>
                              <div className="right">
                                <span className="faint">{a.model}</span>
                              </div>
                            </div>
                          )
                        })}
                      </div>
                    )}
                  </div>

                  {video && (
                    <div className="field">
                      <label>当前片段</label>
                      <video src={video.url} controls style={{ width: 220, borderRadius: 10, border: '1px solid var(--line)' }} />
                    </div>
                  )}

                  {(() => {
                    const takes = bundle.assets
                      .filter((a) => a.ownerKind === 'shot-video' && a.ownerId === shot.id)
                      .sort((a, b) => b.createdAt - a.createdAt)
                    if (!takes.length) return null
                    return (
                      <div className="field">
                        <label>
                          历史片段 · {takes.length} 个版本
                          {takes.length > 1 ? '（点一格就切成片，不会删掉其它版本）' : ''}
                        </label>
                        <div className="takes-strip">
                          {takes.map((t, i) => (
                            <div
                              key={t.id}
                              className={t.id === shot.videoAssetId ? 'take on' : 'take'}
                              title={`${new Date(t.createdAt).toLocaleString()}${t.note ? ` · ${t.note}` : ''}`}
                              onClick={() => void setTake(shot, t.id)}
                            >
                              <video src={t.url} preload="metadata" muted playsInline />
                              <span className="take-ver mono">v{takes.length - i}</span>
                              {t.id === shot.videoAssetId && <span className="take-badge">当前</span>}
                              <button
                                type="button"
                                className="take-play"
                                title="用系统播放器打开这一版"
                                onClick={(e) => {
                                  e.stopPropagation()
                                  void window.studio.openFile(t.path)
                                }}
                              >
                                <Icon name="play" size={11} />
                              </button>
                            </div>
                          ))}
                        </div>
                      </div>
                    )
                  })()}

                  <div className="flexline">
                    <Btn variant="primary" onClick={() => save(shot)} disabled={!isDirty(shot)}>
                      <Icon name="check" size={14} /> 保存镜头
                    </Btn>
                    <Btn onClick={() => genOne(shot, 'keyframe')}>重出关键帧</Btn>
                    <Btn onClick={() => genOne(shot, 'video')}>重出片段</Btn>
                    {video && (
                      <span className="faint mono" style={{ fontSize: 11 }}>
                        {video.path}
                      </span>
                    )}
                  </div>
                </div>
              )}
            </div>
          )
        })}
      </div>

      <input
        ref={fileRef}
        type="file"
        accept="video/mp4,video/quicktime,video/webm,video/x-matroska,.mp4,.mov,.webm,.mkv"
        style={{ display: 'none' }}
        onChange={(e) => {
          void onRefFile(e.target.files?.[0])
          e.target.value = ''
        }}
      />
    </>
  )
}
