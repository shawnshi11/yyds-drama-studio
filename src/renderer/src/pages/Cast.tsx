import { useMemo, useRef, useState } from 'react'
import { Btn, Chip, Disc, Empty, Icon } from '../components/ui'
import { assetMap } from '../lib'
import type { Asset, Character, ProjectBundle } from '../../../shared/types'
import { TTS_VOICES } from '../../../shared/voice'

const MAX_UPLOAD = 12 * 1024 * 1024
const STYLE_LABEL: Record<string, string> = { real: '写实', anime: '动漫', film: '胶片' }
const COUNT_KEY = 'cast:variants'
const COUNTS = [1, 2, 4]

function readCount(): number {
  const raw = Number(window.localStorage.getItem(COUNT_KEY))
  return COUNTS.includes(raw) ? raw : 1
}

export function CastTab({
  bundle,
  reload,
  flash
}: {
  bundle: ProjectBundle
  reload: () => Promise<void>
  flash: (t: string, bad?: boolean) => void
}) {
  const [open, setOpen] = useState<string | null>(null)
  const [prompts, setPrompts] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState<string | null>(null)
  const [dragging, setDragging] = useState<string | null>(null)
  const [count, setCount] = useState(readCount)
  const fileInput = useRef<HTMLInputElement | null>(null)
  const assets = useMemo(() => assetMap(bundle.assets), [bundle.assets])

  const imagesOf = (c: Character) =>
    bundle.assets
      .filter((a) => a.ownerKind === 'character' && a.ownerId === c.id && a.kind === 'image')
      .sort((a, b) => b.createdAt - a.createdAt)

  const extract = async () => {
    await window.studio.characters.extract(bundle.project.id, bundle.episodes[0]?.id)
    flash('正在从剧本提取角色')
  }

  const changeCount = (n: number) => {
    setCount(n)
    window.localStorage.setItem(COUNT_KEY, String(n))
  }

  const genImages = async (c: Character) => {
    setBusy(c.id)
    try {
      await window.studio.characters.images(bundle.project.id, c.id, count)
      flash(`已为「${c.name}」排队生成 ${count} 张设定图`)
    } finally {
      setBusy(null)
    }
  }

  const pick = async (c: Character, assetId: string) => {
    await window.studio.characters.pick(c.id, assetId)
    await reload()
    flash(`「${c.name}」的基准形象已锁定`)
  }

  const saveVoice = async (c: Character, voice: string) => {
    await window.studio.characters.update(bundle.project.id, {
      id: c.id,
      name: c.name,
      description: c.description,
      appearance: c.appearance,
      voice
    })
    await reload()
    flash(`${c.name} 的音色已保存`)
  }

  const saveStyleSource = async (c: Character, styleSource: 'project' | 'reference') => {
    if (styleSource === c.styleSource) return
    await window.studio.characters.update(bundle.project.id, {
      ...c,
      name: c.name,
      description: c.description,
      appearance: c.appearance,
      styleSource
    })
    await reload()
    flash(
      styleSource === 'reference'
        ? `「${c.name}」之后按参考图的画风生成`
        : `「${c.name}」之后按项目画风（${STYLE_LABEL[bundle.project.style]}）生成`
    )
  }

  const savePrompt = async (c: Character) => {
    const appearance = prompts[c.id] ?? c.appearance
    if (appearance === c.appearance) return
    await window.studio.characters.update(bundle.project.id, {
      ...c,
      name: c.name,
      description: c.description,
      appearance
    })
    await reload()
    flash('外观提示词已保存：之后所有镜头都复用它')
  }

  const upload = async (c: Character, files: FileList | File[]) => {
    const list = Array.from(files).filter((f) => f.type.startsWith('image/'))
    if (!list.length) {
      flash('只支持图片文件（PNG / JPEG / WebP）', true)
      return
    }
    for (const file of list) {
      if (file.size > MAX_UPLOAD) {
        flash(`${file.name} 太大（单张上限 12MB）`, true)
        continue
      }
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader()
        reader.onload = () => resolve(String(reader.result))
        reader.onerror = () => reject(new Error('读不到这个文件'))
        reader.readAsDataURL(file)
      })
      try {
        await window.studio.characters.upload(bundle.project.id, c.id, { name: file.name, dataUrl })
      } catch (e) {
        flash(e instanceof Error ? e.message : '上传失败', true)
        return
      }
    }
    await reload()
    flash(`已上传 ${list.length} 张参考图${c.refAssetId ? '' : '，并锁定为基准'}`)
  }

  const removeAsset = async (c: Character, assetId: string) => {
    await window.studio.characters.removeAsset(assetId)
    await reload()
    flash('参考图已删除')
  }

  const pickFile = (c: Character) => {
    setOpen(c.id)
    const input = fileInput.current
    if (!input) return
    input.value = ''
    input.onchange = () => {
      if (input.files) upload(c, input.files)
    }
    input.click()
  }

  return (
    <>
      <input
        ref={fileInput}
        type="file"
        accept="image/png,image/jpeg,image/webp"
        multiple
        style={{ display: 'none' }}
      />
      <p className="hint">
        <span>
          角色的外观只定义一次。你可以<b>上传自己的参考图</b>，也可以让模型生成后挑一张锁定 ——
          锁定的那张是<b>所有镜头的基准</b>；有参考图时，生图会把它一并交给图像模型（服务不支持就自动退回纯文字提示词）。
        </span>
        <span className="grow" />
        <Btn variant="primary" onClick={extract}>
          <Icon name="users" size={14} /> 从剧本提取角色
        </Btn>
      </p>

      <div className="list">
        {bundle.characters.length === 0 && (
          <Empty action={<Btn onClick={extract}>从剧本提取角色</Btn>}>
            还没有角色。生成剧本后，模型会把出场人物与外观提示词一起交给你。
          </Empty>
        )}

        {bundle.characters.map((c) => {
          const isOpen = open === c.id
          const ref = c.refAssetId ? assets.get(c.refAssetId) : undefined
          const images = imagesOf(c)
          const uploads = images.filter((a) => a.source === 'upload')
          const generated = images.filter((a) => a.source !== 'upload')
          const lastModel = generated[0]?.model ?? ''
          const refUnused = lastModel.includes('参考图未用')
          const refNote = generated[0]?.note
          return (
            <div
              key={c.id}
              onDragOver={(e) => {
                if (!e.dataTransfer.types.includes('Files')) return
                e.preventDefault()
                setDragging(c.id)
              }}
              onDragLeave={() => setDragging((d) => (d === c.id ? null : d))}
              onDrop={(e) => {
                e.preventDefault()
                setDragging(null)
                if (e.dataTransfer.files.length) upload(c, e.dataTransfer.files)
              }}
              style={dragging === c.id ? { background: 'var(--accent-soft)', borderRadius: 10 } : undefined}
            >
              <div className="row clickable" onClick={() => setOpen(isOpen ? null : c.id)}>
                <Disc avatar img={ref?.url}>
                  {!ref && <Icon name="users" size={17} />}
                </Disc>
                <div className="who">
                  <div className="name">
                    <span className="txt">{c.name}</span>
                    {ref ? (
                      <Chip tone="green" dot="green">
                        基准已锁定
                      </Chip>
                    ) : (
                      <Chip>未锁定</Chip>
                    )}
                    {uploads.length > 0 && <Chip tone="accent">参考图 {uploads.length}</Chip>}
                    {c.styleSource === 'reference' && <Chip tone="green">跟参考图画风</Chip>}
                    {refUnused && (
                      <span title={refNote ?? '服务没有接受参考图'}>
                        <Chip tone="amber">上次未用参考图</Chip>
                      </span>
                    )}
                  </div>
                  <div className="sub">{c.appearance || c.description || '还没有外观提示词'}</div>
                </div>
                <div className="right">
                  <span onClick={(e) => e.stopPropagation()}>
                    <Btn size="sm" onClick={() => pickFile(c)}>
                      <Icon name="download" size={13} /> 上传参考图
                    </Btn>
                  </span>
                  <span onClick={(e) => e.stopPropagation()} className="flexline" style={{ gap: 4 }}>
                    <div className="seg sm">
                      {COUNTS.map((n) => (
                        <button
                          key={n}
                          type="button"
                          className={n === count ? 'on' : ''}
                          onClick={() => changeCount(n)}
                          title={`每次生成 ${n} 张`}
                        >
                          {n}
                        </button>
                      ))}
                    </div>
                    <Btn
                      size="sm"
                      variant={generated.length ? 'plain' : 'primary'}
                      onClick={() => {
                        genImages(c)
                      }}
                      disabled={busy === c.id}
                      title={`生成 ${count} 张设定图`}
                    >
                      {busy === c.id ? <i className="spin" /> : <Icon name="image" size={13} />}
                      生成
                    </Btn>
                  </span>
                  <span className="chev" style={{ transform: isOpen ? 'rotate(90deg)' : undefined, transition: 'transform .15s' }}>
                    <Icon name="chev" size={16} />
                  </span>
                </div>
              </div>

              {isOpen && (
                <div className="editor">
                  <div className="field">
                    <label>外观提示词（静态特征：年龄、发型、脸型、服装，不要写表情与动作）</label>
                    <div className="inline">
                      <input
                        style={{ flex: 1 }}
                        value={prompts[c.id] ?? c.appearance}
                        onChange={(e) => setPrompts((p) => ({ ...p, [c.id]: e.target.value }))}
                      />
                      <Btn onClick={() => savePrompt(c)} disabled={(prompts[c.id] ?? c.appearance) === c.appearance}>
                        保存
                      </Btn>
                    </div>
                  </div>

                  <div className="field">
                    <label>画风来源：有参考图时，生成的角色图按谁的画风来</label>
                    <div className="flexline">
                      <div className="seg sm">
                        <button
                          type="button"
                          className={c.styleSource === 'project' ? 'on' : ''}
                          onClick={() => saveStyleSource(c, 'project')}
                        >
                          跟项目（{STYLE_LABEL[bundle.project.style]}）
                        </button>
                        <button
                          type="button"
                          className={c.styleSource === 'reference' ? 'on' : ''}
                          onClick={() => saveStyleSource(c, 'reference')}
                          disabled={uploads.length === 0}
                          title={uploads.length === 0 ? '先上传一张参考图' : ''}
                        >
                          跟参考图
                        </button>
                      </div>
                      <span className="faint" style={{ fontSize: 11.5 }}>
                        「跟参考图」会明确要求模型保留原图画风，不把动漫角色重画成真人
                      </span>
                    </div>
                  </div>

                  <div className="field">
                    <label>配音音色 · 导出时这一角色的台词用它念</label>
                    <select
                      value={c.voice || ''}
                      onChange={(e) => saveVoice(c, e.target.value)}
                      style={{ width: 240 }}
                    >
                      <option value="">默认（用设置里的默认音色）</option>
                      {TTS_VOICES.map((v) => (
                        <option key={v.id} value={v.id}>{v.label}</option>
                      ))}
                    </select>
                  </div>

                  <div className="field">
                    <label>参考图（可多张，拖进来也行）· 点一张设为基准</label>
                    {uploads.length === 0 && (
                      <div
                        className="dropzone"
                        onClick={() => pickFile(c)}
                        onDragOver={(e) => {
                          e.preventDefault()
                          setDragging(c.id)
                        }}
                        onDragLeave={() => setDragging(null)}
                        onDrop={(e) => {
                          e.preventDefault()
                          setDragging(null)
                          if (e.dataTransfer.files.length) upload(c, e.dataTransfer.files)
                        }}
                      >
                        <Icon name="download" size={16} />
                        把图片拖到这里，或点击选择（PNG / JPEG / WebP，单张 ≤12MB）
                      </div>
                    )}
                    {uploads.length > 0 && (
                      <div className="candidates">
                        {uploads.map((a) => (
                          <div key={a.id} className="candidate">
                            <div style={{ position: 'relative' }}>
                              <img
                                className={`thumb pick ${c.refAssetId === a.id ? 'selected' : ''}`}
                                style={{ width: 78, height: 138 }}
                                src={a.url}
                                alt=""
                                onClick={() => pick(c, a.id)}
                              />
                              <button
                                type="button"
                                className="asset-x"
                                title="删除这张参考图"
                                onClick={() => removeAsset(c, a.id)}
                              >
                                ×
                              </button>
                            </div>
                            <span>{c.refAssetId === a.id ? '基准' : '上传'}</span>
                          </div>
                        ))}
                        <div className="candidate" onClick={() => pickFile(c)}>
                          <div className="thumb add-more">
                            <Icon name="plus" size={18} />
                          </div>
                          <span>再加一张</span>
                        </div>
                      </div>
                    )}
                  </div>

                  {generated.length > 0 ? (
                    <div className="field">
                      <label>模型生成的候选 · 点一张设为基准</label>
                      <div className="candidates">
                        {generated.map((a: Asset) => (
                          <div key={a.id} className="candidate">
                            <img
                              className={`thumb pick ${c.refAssetId === a.id ? 'selected' : ''}`}
                              style={{ width: 78, height: 138 }}
                              src={a.url}
                              alt=""
                              onClick={() => pick(c, a.id)}
                            />
                            <span
                              title={a.note}
                              style={a.model.includes('参考图未用') ? { color: 'var(--amber)' } : undefined}
                            >
                              {c.refAssetId === a.id
                                ? '基准'
                                : a.model.includes('参考图未用')
                                  ? '未用参考图'
                                  : new Date(a.createdAt).toLocaleTimeString('zh-CN', {
                                      hour: '2-digit',
                                      minute: '2-digit'
                                    })}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  ) : (
                    <div className="faint" style={{ fontSize: 12 }}>
                      还没有生成过设定图。上传一张自己的图，或者点「生成」让模型出 {count} 张候选。
                    </div>
                  )}

                  {refNote && (
                    <div className="faint" style={{ fontSize: 11.5, lineHeight: 1.6, userSelect: 'text' }}>
                      上次没用上参考图的原因（服务端原话）：{refNote}
                    </div>
                  )}

                  <div className="flexline">
                    <Btn onClick={() => genImages(c)}>
                      <Icon name="image" size={14} /> 生成 {count} 张
                    </Btn>
                    <span className="faint" style={{ fontSize: 11.5 }}>
                      {c.description}
                    </span>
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
