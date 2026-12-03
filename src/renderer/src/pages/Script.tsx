import { useEffect, useState } from 'react'
import { Btn, Chip, Empty, Icon } from '../components/ui'
import { charCount } from '../lib'
import type { Episode, ProjectBundle } from '../../../shared/types'

export function ScriptTab({
  bundle,
  reload,
  flash,
  onGoBoard,
  onPickEpisode
}: {
  bundle: ProjectBundle
  reload: () => Promise<void>
  flash: (t: string, bad?: boolean) => void
  onGoBoard: () => void
  onPickEpisode: (id: string) => void
}) {
  const [open, setOpen] = useState<string | null>(bundle.episodes[0]?.id ?? null)
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const [savingId, setSavingId] = useState<string | null>(null)
  const [guide, setGuide] = useState<Record<string, string>>({})
  const [importFor, setImportFor] = useState<string | null>(null)
  const [rawText, setRawText] = useState<Record<string, string>>({})
  const [projectGuide, setProjectGuide] = useState(bundle.project.guidance ?? '')

  const saveGuide = async (ep: Episode) => {
    const text = guide[ep.id] ?? ep.guidance ?? ''
    if (text === (ep.guidance ?? '')) return
    await window.studio.episodes.guidance(ep.id, text)
    await reload()
    flash(`第 ${ep.idx} 集的创作要求已保存`)
  }

  const saveProjectGuide = async () => {
    if (projectGuide === (bundle.project.guidance ?? '')) return
    await window.studio.projects.update(bundle.project.id, { guidance: projectGuide })
    await reload()
    flash('全剧要求已保存：之后的剧本与分镜都会带上它')
  }

  useEffect(() => {
    if (!open && bundle.episodes[0]) setOpen(bundle.episodes[0].id)
  }, [bundle.episodes, open])

  const draftOf = (ep: Episode) => drafts[ep.id] ?? ep.script
  const dirty = (ep: Episode) => drafts[ep.id] !== undefined && drafts[ep.id] !== ep.script

  const generateOne = async (ep: Episode) => {
    await window.studio.episodes.script(bundle.project.id, ep.id)
    flash(`第 ${ep.idx} 集剧本已排队生成`)
  }

  const generateAll = async () => {
    const targets = bundle.episodes.filter((e) => !e.script.trim() || !e.edited)
    const list = targets.length ? targets : bundle.episodes
    for (const ep of list) await window.studio.episodes.script(bundle.project.id, ep.id)
    flash(`${list.length} 集剧本已排队生成`)
  }

  const startRewrite = async (ep: Episode) => {
    const raw = (rawText[ep.id] ?? '').trim()
    if (!raw) return
    const ok = confirm(
      `会把粘贴的原文改写成第 ${ep.idx} 集的剧本，并**覆盖**这一集现在的剧本正文。\n\n` +
        (ep.edited ? '这一集的剧本被手动改过，覆盖后找不回来（可以先复制一份出来）。\n\n' : '') +
        '改完之后角色不会自动更新，记得去「角色」页点一次「提取角色」。继续？'
    )
    if (!ok) return
    await window.studio.episodes.rewrite(bundle.project.id, ep.id, raw)
    setImportFor(null)
    flash(`第 ${ep.idx} 集正在按原文改写`)
  }

  const save = async (ep: Episode) => {
    setSavingId(ep.id)
    try {
      await window.studio.episodes.update(ep.id, { script: draftOf(ep) })
      setDrafts((d) => {
        const next = { ...d }
        delete next[ep.id]
        return next
      })
      await reload()
      flash('剧本已保存')
    } finally {
      setSavingId(null)
    }
  }

  return (
    <>
      <p className="hint">
        剧本先有，镜头才有。改过的剧本会被标记为 <b>已编辑</b>，重新生成不会覆盖它。
        <span className="grow" />
        <Btn onClick={() => window.studio.episodes.outline(bundle.project.id)}>
          <Icon name="spark" size={14} /> 重新生成大纲
        </Btn>
        <Btn variant="primary" onClick={generateAll} disabled={bundle.episodes.length === 0}>
          <Icon name="script" size={14} /> 生成全部剧本
        </Btn>
      </p>

      <div className="list" style={{ marginBottom: 10 }}>
        <div className="editor" style={{ borderTop: 0, background: 'var(--card)' }}>
          <div className="field">
            <label>全剧要求（可选）· 追加到默认提示词之后，作用于剧本与分镜</label>
            <textarea
              rows={2}
              placeholder="例：台词不超过两句、不要出现血腥描写、每集结尾必须留一个反转"
              value={projectGuide}
              onChange={(e) => setProjectGuide(e.target.value)}
              onBlur={saveProjectGuide}
            />
          </div>
          <div className="flexline">
            <Btn variant="primary" onClick={saveProjectGuide} disabled={projectGuide === (bundle.project.guidance ?? '')}>
              <Icon name="check" size={14} /> 保存全剧要求
            </Btn>
            <span className="faint" style={{ fontSize: 11.5 }}>
              每集还能再写一条只作用于自己那集的要求
            </span>
          </div>
        </div>
      </div>

      <div className="list">
        {bundle.episodes.length === 0 && (
          <Empty
            action={
              <Btn variant="primary" onClick={() => window.studio.episodes.outline(bundle.project.id)}>
                生成分集大纲
              </Btn>
            }
          >
            还没有分集。先让模型把这一句话拆成 {bundle.project.episodeCount} 集。
          </Empty>
        )}

        {bundle.episodes.map((ep) => {
          const isOpen = open === ep.id
          const words = charCount(ep.script)
          return (
            <div key={ep.id}>
              <div className="row clickable" onClick={() => setOpen(isOpen ? null : ep.id)}>
                <Chip tone="sq">{String(ep.idx).padStart(2, '0')}</Chip>
                <div className="who">
                  <div className="name">
                    <span className="txt">{ep.title}</span>
                    {ep.edited ? <Chip tone="amber">已编辑</Chip> : null}
                  </div>
                  <div className="sub">
                    {ep.script
                      ? `${words} 字 · ${ep.shotCount ?? 0} 个镜头 · ${ep.summary.slice(0, 40)}`
                      : ep.summary || '还没生成剧本'}
                  </div>
                </div>
                <div className="right">
                  <span className={`dot ${ep.script ? 'green' : 'idle'}`} />
                  <Btn
                    size="sm"
                    onClick={() => {
                      generateOne(ep)
                    }}
                  >
                    {ep.script ? '重新生成' : '生成剧本'}
                  </Btn>
                  <span className="chev" style={{ transform: isOpen ? 'rotate(90deg)' : undefined, transition: 'transform .15s' }}>
                    <Icon name="chev" size={16} />
                  </span>
                </div>
              </div>

              {isOpen && (
                <div className="editor">
                  <div className="field">
                    <label>从原文改写（小说 / 大纲 / 梗概）· 会覆盖这一集现有剧本</label>
                    <div className="flexline">
                      <Btn size="sm" onClick={() => setImportFor(importFor === ep.id ? null : ep.id)}>
                        <Icon name="plus" size={12} /> {importFor === ep.id ? '收起' : '粘贴原文'}
                      </Btn>
                      <span className="faint" style={{ fontSize: 11.5 }}>
                        改写成【场景】+ 角色：台词 的格式，分镜的逐句保真就靠它
                      </span>
                    </div>
                    {importFor === ep.id && (
                      <>
                        <textarea
                          rows={6}
                          placeholder="把小说章节或大纲粘到这里…（上限 20 万字）"
                          value={rawText[ep.id] ?? ''}
                          onChange={(e) => setRawText((r) => ({ ...r, [ep.id]: e.target.value }))}
                        />
                        <div className="flexline">
                          <Btn variant="primary" size="sm" onClick={() => startRewrite(ep)} disabled={!(rawText[ep.id] ?? '').trim()}>
                            <Icon name="spark" size={12} /> 开始改写
                          </Btn>
                          <span className="faint" style={{ fontSize: 11.5 }}>
                            改写是任务，排队后可在「任务」页看结果
                          </span>
                        </div>
                      </>
                    )}
                  </div>
                  <div className="field">
                    <label>本集要求（可选）· 只作用于第 {ep.idx} 集的剧本与分镜</label>
                    <textarea
                      rows={2}
                      placeholder="例：这一集在 4 分钟内解决，只保留 GPT 和 Claude 两条线"
                      value={guide[ep.id] ?? ep.guidance ?? ''}
                      onChange={(e) => setGuide((g) => ({ ...g, [ep.id]: e.target.value }))}
                      onBlur={() => saveGuide(ep)}
                    />
                  </div>
                  <textarea
                    className="script-area"
                    value={draftOf(ep)}
                    placeholder="剧本正文…（【场景】地点 · 时间 · 天气，然后 角色：（动作）台词）"
                    onChange={(e) => setDrafts((d) => ({ ...d, [ep.id]: e.target.value }))}
                  />
                  <div className="flexline">
                    <Btn variant="primary" onClick={() => save(ep)} disabled={!dirty(ep) || savingId === ep.id}>
                      {savingId === ep.id ? <i className="spin" /> : <Icon name="check" size={14} />}
                      保存剧本
                    </Btn>
                    <Btn variant="ghost" onClick={() => generateOne(ep)}>
                      重新生成
                    </Btn>
                    <Btn
                      variant="ghost"
                      onClick={() => {
                        onPickEpisode(ep.id)
                        onGoBoard()
                      }}
                      disabled={!ep.script}
                    >
                      用这一集做分镜 <Icon name="chev" size={13} />
                    </Btn>
                    {dirty(ep) && (
                      <span className="faint" style={{ fontSize: 11.5 }}>
                        有未保存的修改
                      </span>
                    )}
                  </div>
                </div>
              )}
            </div>
          )
        })}
      </div>
    </>
  )
}
