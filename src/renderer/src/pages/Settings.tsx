import { useEffect, useRef, useState } from 'react'
import { Btn, Chip, Icon, Seg, Toggle } from '../components/ui'
import type { AppInfo, KeySlot, ProviderSettings } from '../../../shared/types'
import { VIDEO_PROTOCOLS, VIDEO_RESOLUTIONS } from '../../../shared/video'
import { TTS_VOICES } from '../../../shared/voice'
import type { ModelRole } from '../../../shared/types'

type Save = (patch: unknown, note?: string) => Promise<void>

/** 推荐位的默认地址；用户配过别的网关就显示他自己的那个 */
const DEFAULT_GATEWAY = 'https://api.yydsrouter.com/v1'

const ROLE_LABEL: Record<ModelRole, string> = {
  llm: '文本',
  image: '图像',
  video: '视频',
  tts: '配音'
}

const DURATIONS = [
  { id: '5', label: '5 秒' },
  { id: '10', label: '10 秒' },
  { id: '15', label: '15 秒' },
  { id: '0', label: '不限制' }
]

export function SettingsPage({ flash }: { flash: (t: string, bad?: boolean) => void }) {
  const [s, setS] = useState<ProviderSettings | null>(null)
  const [info, setInfo] = useState<AppInfo | null>(null)
  const [keys, setKeys] = useState<Record<KeySlot, string>>({ llm: '', image: '', video: '', tts: '' })
  const [testing, setTesting] = useState<KeySlot | null>(null)
  const [gatewayUrl, setGatewayUrl] = useState(DEFAULT_GATEWAY)
  const urlTouched = useRef(false)
  const [gatewayKey, setGatewayKey] = useState('')
  const [importing, setImporting] = useState(false)
  const [importNote, setImportNote] = useState<{ text: string; bad: boolean } | null>(null)

  const load = async () => {
    const next = await window.studio.settings.get()
    setS(next)
    setInfo(await window.studio.info())
    // 只在用户没手动改过的情况下回填：优先上次接入的网关，其次当前文本端点，最后才是推荐默认值
    if (!urlTouched.current) {
      setGatewayUrl(
        next.gateway?.baseUrl || next.llm.baseUrl || next.video.url.replace(/\/videos$/, '') || DEFAULT_GATEWAY
      )
    }
  }

  useEffect(() => {
    load()
  }, [])

  if (!s) return <div className="wrap"><p className="hint">读取设置…</p></div>

  const save: Save = async (patch, note = '已保存') => {
    await window.studio.settings.save(patch)
    await load()
    flash(note)
  }

  const importGateway = async () => {
    setImporting(true)
    setImportNote(null)
    try {
      const r = await window.studio.settings.importGateway({ baseUrl: gatewayUrl, key: gatewayKey || undefined })
      await load()
      setGatewayKey('')
      const roles = Object.entries(r.applied)
        .filter(([, id]) => Boolean(id))
        .map(([role, id]) => `${ROLE_LABEL[role as ModelRole]} ${id}`)
        .join(' · ')
      setImportNote({ text: `已从 ${r.site} 导入：${roles}${r.warning ? ` ｜ ${r.warning}` : ''}`, bad: false })
      flash('网关配置已导入')
    } catch (e) {
      setImportNote({ text: e instanceof Error ? e.message : '导入失败', bad: true })
      flash('导入失败', true)
    } finally {
      setImporting(false)
    }
  }

  const applyRole = async (role: ModelRole, model: string) => {
    if (!s.gateway) return
    const patch: Record<string, unknown> = {}
    if (role === 'llm') patch.llm = { mode: 'api', baseUrl: s.gateway.baseUrl, model }
    if (role === 'image') patch.image = { mode: 'api', baseUrl: s.gateway.baseUrl, model }
    if (role === 'tts') patch.tts = { mode: 'api', baseUrl: s.gateway.baseUrl, model }
    if (role === 'video')
      patch.video = { mode: 'http', url: `${s.gateway.baseUrl}/videos`, model, protocol: 'auto' }
    await save(patch, `${ROLE_LABEL[role]}模型已切换为 ${model}`)
  }

  const saveKey = async (slot: KeySlot) => {
    const has = await window.studio.settings.setKey(slot, keys[slot])
    setKeys((k) => ({ ...k, [slot]: '' }))
    await load()
    flash(has ? 'Key 已存入 macOS 钥匙串' : 'Key 已清除')
  }

  const test = async (slot: KeySlot) => {
    setTesting(slot)
    try {
      flash(await window.studio.settings.test(slot))
    } catch (e) {
      flash(e instanceof Error ? e.message : '连通失败', true)
    } finally {
      setTesting(null)
    }
  }

  const keyRow = (slot: KeySlot, placeholder: string, hasKey: boolean, label: string, sub: string) => (
    <div className="row">
      <Icon name="key" size={17} />
      <div className="who">
        <div className="name">
          <span className="txt">{label}</span>
          {hasKey && <Chip tone="green" dot="green">已存钥匙串</Chip>}
        </div>
        <div className="sub">{sub}</div>
      </div>
      <div className="right">
        <input
          type="password"
          style={{ width: 220 }}
          placeholder={hasKey ? '输入新 Key 以替换' : placeholder}
          value={keys[slot]}
          onChange={(e) => setKeys({ ...keys, [slot]: e.target.value })}
        />
        <Btn size="sm" onClick={() => saveKey(slot)} disabled={!keys[slot]}>
          保存
        </Btn>
        <Btn size="sm" onClick={() => test(slot)} disabled={testing === slot}>
          {testing === slot ? <i className="spin" /> : null} 测试
        </Btn>
      </div>
    </div>
  )

  return (
    <div className="wrap">
      <p className="hint">
        三个模型各自独立开关、各自端点与 Key，可以混用（比如剧本走真模型、图片走本地渲染）。Key 只存在 macOS 钥匙串里。
      </p>

      {/* --------------------------------------------------- 一键接入 */}
      {/* --------------------------------------------------- 一键接入（推荐） */}
      <div className="hero">
        <div className="hero-head">
          <span className="hero-badge">推荐</span>
          <span className="hero-title">用 yydsrouter，一次把四个模型配好</span>
          <span className="grow" />
          <a className="hero-link" href="https://yydsrouter.com" target="_blank" rel="noreferrer">
            去 yydsrouter 拿 Key ↗
          </a>
        </div>
        <p className="hero-sub">
          一个网关同时提供文本、图像、视频、配音（Gemini / Claude / GPT 全系，视频含原生音轨）。
          填地址和 Key，剩下的自动配：探测 <span className="mono">/v1/models</span> 与{' '}
          <span className="mono">/api/pricing</span>，按模型的 tags 分到四个角色。Key 只填一次，四个角色共用。
        </p>
        <div className="hero-form">
          <input
            style={{ width: 280 }}
            value={gatewayUrl}
            placeholder="https://api.yydsrouter.com/v1"
            onChange={(e) => {
              urlTouched.current = true
              setGatewayUrl(e.target.value)
            }}
          />
          <input
            type="password"
            style={{ width: 200 }}
            value={gatewayKey}
            placeholder="sk-…（留空则复用已存的）"
            onChange={(e) => setGatewayKey(e.target.value)}
          />
          <Btn variant="primary" onClick={importGateway} disabled={importing}>
            {importing ? <i className="spin" /> : <Icon name="download" size={14} />} 一键接入
          </Btn>
          {s.gateway ? (
            <Chip tone="green" dot="green">已接入 {s.gateway.models.length} 个模型</Chip>
          ) : (
            <Chip>还没接入 · 现在用的是下面手动填的配置</Chip>
          )}
        </div>

        {importNote && (
          <div className="hero-note" style={{ color: importNote.bad ? 'var(--red)' : 'var(--fg)' }}>
            {importNote.text}
          </div>
        )}

        {s.gateway && (
          <div className="hero-roles">
            <span className="faint" style={{ fontSize: 11.5 }}>四个角色</span>
            {(['llm', 'image', 'video', 'tts'] as ModelRole[]).map((role) => {
              const current =
                role === 'llm' ? s.llm.model : role === 'image' ? s.image.model : role === 'tts' ? s.tts.model : s.video.model
              const pool = s.gateway!.models.filter((m) => m.role === role)
              return (
                <span key={role} style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                  <span className="faint" style={{ fontSize: 11 }}>{ROLE_LABEL[role]}</span>
                  <select
                    style={{ width: 192 }}
                    value={pool.some((m) => m.id === current) ? current : ''}
                    onChange={(e) => void applyRole(role, e.target.value)}
                  >
                    {!pool.some((m) => m.id === current) && <option value="">{current || '（未设置）'}</option>}
                    {pool.map((m) => (
                      <option key={m.id} value={m.id} title={m.description}>
                        {m.id}
                      </option>
                    ))}
                  </select>
                </span>
              )
            })}
          </div>
        )}
      </div>

      <div className="section-title">手动配置 · 端点与 Key</div>
      {/* --------------------------------------------------- 文本模型 */}
      <div className="section-title">文本模型 · 写剧本与分镜</div>
      <div className="list">
        <div className="row">
          <Icon name="script" size={17} />
          <div className="who">
            <div className="name">
              <span className="txt">Mock 模式</span>
              {s.llm.mode === 'mock' ? (
                <Chip tone="accent">本地模板 · 不联网</Chip>
              ) : (
                <Chip tone="green" dot="green">调用真实模型</Chip>
              )}
            </div>
            <div className="sub">
              {s.llm.mode === 'mock'
                ? '大纲、剧本、分镜都由本地中文模板产出，结构与真实模型一致'
                : '走 OpenAI 兼容 /chat/completions'}
            </div>
          </div>
          <div className="right">
            <Toggle
              on={s.llm.mode === 'mock'}
              onChange={(v) =>
                save({ llm: { mode: v ? 'mock' : 'api' } }, v ? '文本模型已切到 Mock' : '文本模型已切到真实模型')
              }
            />
          </div>
        </div>

        {s.llm.mode === 'api' && (
          <>
            <div className="row">
              <Icon name="layers" size={17} />
              <div className="who">
                <div className="name"><span className="txt">端点与模型</span></div>
                <div className="sub">任何实现 /chat/completions 的服务：OpenAI、DeepSeek、火山方舟、通义、本地 Ollama</div>
              </div>
              <div className="right">
                <input
                  style={{ width: 220 }}
                  value={s.llm.baseUrl}
                  onChange={(e) => setS({ ...s, llm: { ...s.llm, baseUrl: e.target.value } })}
                  onBlur={() => save({ llm: { baseUrl: s.llm.baseUrl } })}
                />
                <input
                  style={{ width: 150 }}
                  value={s.llm.model}
                  onChange={(e) => setS({ ...s, llm: { ...s.llm, model: e.target.value } })}
                  onBlur={() => save({ llm: { model: s.llm.model } })}
                />
              </div>
            </div>
            {keyRow('llm', 'sk-…', s.llm.hasKey, 'API Key', '存 macOS 钥匙串，不落数据库、不进渲染进程')}
          </>
        )}
      </div>

      {/* --------------------------------------------------- 图像模型 */}
      <div className="section-title">图像模型 · 角色设定图与关键帧</div>
      <div className="list">
        <div className="row">
          <Icon name="image" size={17} />
          <div className="who">
            <div className="name">
              <span className="txt">Mock 模式</span>
              {s.image.mode === 'mock' ? (
                <Chip tone="accent">本地渲染 · 不联网</Chip>
              ) : (
                <Chip tone="green" dot="green">调用真实模型</Chip>
              )}
            </div>
            <div className="sub">
              {s.image.mode === 'mock'
                ? '本地渲染占位图：SVG → 离屏窗口 → 真 PNG，720×1280'
                : '走 OpenAI 兼容 /images/generations，支持 b64_json 与 url 两种返回'}
            </div>
          </div>
          <div className="right">
            <Toggle
              on={s.image.mode === 'mock'}
              onChange={(v) =>
                save({ image: { mode: v ? 'mock' : 'api' } }, v ? '图像模型已切到 Mock' : '图像模型已切到真实模型')
              }
            />
          </div>
        </div>

        {s.image.mode === 'api' && (
          <>
            <div className="row">
              <Icon name="layers" size={17} />
              <div className="who">
                <div className="name"><span className="txt">端点与模型</span></div>
                <div className="sub">例：火山方舟 https://ark.cn-beijing.volces.com/api/v3 + doubao-seedream-4-0</div>
              </div>
              <div className="right">
                <input
                  style={{ width: 220 }}
                  value={s.image.baseUrl}
                  onChange={(e) => setS({ ...s, image: { ...s.image, baseUrl: e.target.value } })}
                  onBlur={() => save({ image: { baseUrl: s.image.baseUrl } })}
                />
                <input
                  style={{ width: 150 }}
                  value={s.image.model}
                  onChange={(e) => setS({ ...s, image: { ...s.image, model: e.target.value } })}
                  onBlur={() => save({ image: { model: s.image.model } })}
                />
              </div>
            </div>
            {keyRow('image', 'ark-…', s.image.hasKey, '图像模型 Key', '可以和文本模型用同一把 Key，也可以各用各的')}
          </>
        )}
      </div>

      {/* --------------------------------------------------- 配音模型 */}
      <div className="section-title">配音模型 · 台词配音</div>
      <div className="list">
        <div className="row">
          <Icon name="play" size={17} />
          <div className="who">
            <div className="name">
              <span className="txt">Mock 模式</span>
              {s.tts.mode === 'mock' ? (
                <Chip tone="accent">等长静音 · 不联网</Chip>
              ) : (
                <Chip tone="green" dot="green">调用真实配音</Chip>
              )}
            </div>
            <div className="sub">
              {s.tts.mode === 'mock'
                ? '按 4.5 字/秒生成等长静音，导出链路照样能跑通'
                : '走 OpenAI 兼容 /audio/speech（Gemini TTS，网关只回 wav）'}
            </div>
          </div>
          <div className="right">
            <Toggle
              on={s.tts.mode === 'mock'}
              onChange={(v) => save({ tts: { mode: v ? 'mock' : 'api' } }, v ? '配音已切到 Mock' : '配音已切到真实模型')}
            />
          </div>
        </div>

        {s.tts.mode === 'api' && (
          <>
            <div className="row">
              <Icon name="layers" size={17} />
              <div className="who">
                <div className="name"><span className="txt">端点与模型</span></div>
                <div className="sub">例：https://api.yydsrouter.com/v1 + gemini-3.8-flash-tts（lite 版更便宜）</div>
              </div>
              <div className="right">
                <input
                  style={{ width: 220 }}
                  value={s.tts.baseUrl}
                  onChange={(e) => setS({ ...s, tts: { ...s.tts, baseUrl: e.target.value } })}
                  onBlur={() => save({ tts: { baseUrl: s.tts.baseUrl } })}
                />
                <input
                  style={{ width: 180 }}
                  value={s.tts.model}
                  onChange={(e) => setS({ ...s, tts: { ...s.tts, model: e.target.value } })}
                  onBlur={() => save({ tts: { model: s.tts.model } })}
                />
              </div>
            </div>
            <div className="row">
              <Icon name="users" size={17} />
              <div className="who">
                <div className="name"><span className="txt">默认音色</span></div>
                <div className="sub">角色没单独指定音色时用它；每个角色可以在「角色」页各挑一个</div>
              </div>
              <div className="right">
                <select
                  value={s.tts.voice}
                  onChange={(e) => save({ tts: { voice: e.target.value } }, '默认音色已保存')}
                  style={{ width: 200 }}
                >
                  {TTS_VOICES.map((v) => (
                    <option key={v.id} value={v.id}>{v.label}</option>
                  ))}
                </select>
              </div>
            </div>
            {keyRow('tts', 'sk-…', s.tts.hasKey, '配音 Key', '和视频/文本同一个网关时可以直接填同一把 Key')}
          </>
        )}
      </div>

      {/* --------------------------------------------------- 视频模型 */}
      <div className="section-title">视频模型 · 文生视频 / 文 + 图生视频</div>
      <div className="list">
        <div className="row">
          <Icon name="video" size={17} />
          <div className="who">
            <div className="name">
              <span className="txt">Mock 模式</span>
              {s.video.mode === 'mock' ? (
                <Chip tone="accent">本地 ffmpeg · 不联网</Chip>
              ) : (
                <Chip tone="green" dot="green">调用真实服务</Chip>
              )}
            </div>
            <div className="sub">
              {s.video.mode === 'mock'
                ? '本地 ffmpeg 出片：有首帧就用首帧推镜，没有就按画面描述渲染首帧再推'
                : '通用 HTTP 契约：POST {prompt, duration, model, image?} → {video_url} 或 {task_id}'}
            </div>
          </div>
          <div className="right">
            <Toggle
              on={s.video.mode === 'mock'}
              onChange={(v) =>
                save({ video: { mode: v ? 'mock' : 'http' } }, v ? '视频模型已切到 Mock' : '视频模型已切到真实服务')
              }
            />
          </div>
        </div>

        <div className="row">
          <Icon name="clock" size={17} />
          <div className="who">
            <div className="name"><span className="txt">单段时长上限</span></div>
            <div className="sub">
              分镜里写超了的镜头按上限生成，并在分镜行上标出来
              {s.video.maxDuration > 0 ? `（当前 ${s.video.maxDuration}s）` : '（当前不限制）'}
            </div>
          </div>
          <div className="right">
            <Seg
              small
              value={String(s.video.maxDuration)}
              options={DURATIONS}
              onChange={(v) => save({ video: { maxDuration: Number(v) } }, '时长上限已保存')}
            />
          </div>
        </div>

        <div className="row">
          <Icon name="layers" size={17} />
          <div className="who">
            <div className="name"><span className="txt">视频协议</span></div>
            <div className="sub">
              {s.video.protocol === 'auto'
                ? '自动：模型名含 omni 就按 Omni 的输入规则发（多图分档、参考视频、resolution）'
                : s.video.protocol === 'omni'
                  ? 'Omni：最多 6 张参考图（1 张=首帧、2 张=首尾帧、3+ 张=参考图生成）+ 最多 3 条参考视频'
                  : '通用：只带一张首帧的最保守写法，不传参考图与参考视频'}
            </div>
          </div>
          <div className="right">
            <Seg
              small
              value={s.video.protocol}
              options={VIDEO_PROTOCOLS.map((p) => ({ id: p.id, label: p.label }))}
              onChange={(v) => save({ video: { protocol: v } }, '视频协议已保存')}
            />
          </div>
        </div>

        <div className="row">
          <Icon name="image" size={17} />
          <div className="who">
            <div className="name"><span className="txt">输出分辨率档</span></div>
            <div className="sub">
              只有 Omni 协议会把 <span className="mono">resolution</span> 发出去；导出时统一归一到 720×1280
              {s.video.resolution !== '720p' ? '（低档位会放大，只是省钱用）' : ''}
            </div>
          </div>
          <div className="right">
            <Seg
              small
              value={s.video.resolution}
              options={VIDEO_RESOLUTIONS.map((r) => ({ id: r.id, label: r.label }))}
              onChange={(v) => save({ video: { resolution: v } }, '分辨率档已保存')}
            />
          </div>
        </div>

        {s.video.mode === 'http' && (
          <>
            <div className="row">
              <Icon name="layers" size={17} />
              <div className="who">
                <div className="name"><span className="txt">服务地址与模型名</span></div>
                <div className="sub">
                  指向你自己的转接层（可灵 / 即梦 / Runway）。有首帧时请求里带 <span className="mono">image</span>
                  ，没有就不带 —— 这就是文生与文 + 图生的区别
                </div>
              </div>
              <div className="right">
                <input
                  style={{ width: 260 }}
                  placeholder="https://…/videos"
                  value={s.video.url}
                  onChange={(e) => setS({ ...s, video: { ...s.video, url: e.target.value } })}
                  onBlur={() => save({ video: { url: s.video.url } })}
                />                <input
                  style={{ width: 150 }}
                  placeholder="模型名（可空）"
                  value={s.video.model}
                  onChange={(e) => setS({ ...s, video: { ...s.video, model: e.target.value } })}
                  onBlur={() => save({ video: { model: s.video.model } })}
                />
              </div>
            </div>
            {keyRow('video', '服务需要的 Key（可空）', s.video.hasKey, '视频服务 Key', '很多转接层用 Bearer 鉴权；不需要就留空')}
          </>
        )}
      </div>

      {/* --------------------------------------------------- 环境 */}
      <div className="section-title">数据与运行环境</div>
      <div className="list">
        <div className="row">
          <Icon name="folder" size={17} />
          <div className="who">
            <div className="name"><span className="txt">项目与素材目录</span></div>
            <div className="sub mono">{info?.mediaDir}</div>
          </div>
          <div className="right">
            <Btn size="sm" onClick={() => info && window.studio.reveal(info.mediaDir)}>打开</Btn>
          </div>
        </div>
        <div className="row">
          <Icon name="layers" size={17} />
          <div className="who">
            <div className="name"><span className="txt">本地数据库</span></div>
            <div className="sub mono">{info?.dataDir}/studio.db</div>
          </div>
          <div className="right">
            <Btn size="sm" onClick={() => info && window.studio.reveal(info.dataDir)}>打开</Btn>
          </div>
        </div>
        <div className="row">
          <Icon name="film" size={17} />
          <div className="who">
            <div className="name">
              <span className="txt">ffmpeg</span>
              {info?.ffmpeg ? <Chip tone="green" dot="green">可用</Chip> : <Chip tone="red" dot="red">未找到</Chip>}
            </div>
            <div className="sub">用于本地出片与合并导出；没装的话 Mock 视频与导出不可用</div>
          </div>
          <div className="right">
            <span className="faint mono">v{info?.version}</span>
          </div>
        </div>
      </div>
    </div>
  )
}
