import { useEffect, useState } from 'react'
import type { ReactNode } from 'react'

/* ------------------------------------------------------------------ icons */

const paths: Record<string, ReactNode> = {
  film: (
    <>
      <rect x="3" y="4" width="18" height="16" rx="2.5" />
      <path d="M7.5 4v16M16.5 4v16M3 9h4.5M3 15h4.5M16.5 9H21M16.5 15H21" />
    </>
  ),
  script: (
    <>
      <path d="M6 3.5h8l4.5 4.5v12H6z" />
      <path d="M14 3.5V8h4.5M9 12h6M9 15.5h4.5" />
    </>
  ),
  users: (
    <>
      <circle cx="9" cy="8" r="3" />
      <path d="M3.5 19c0-3 2.5-5 5.5-5s5.5 2 5.5 5" />
      <path d="M15.5 6.2a3 3 0 0 1 0 5.6M17 14.3c2 .6 3.5 2.3 3.5 4.7" />
    </>
  ),
  board: (
    <>
      <rect x="3" y="4" width="18" height="16" rx="2.5" />
      <path d="M9 4v16M15 4v16M3 10h18" />
    </>
  ),
  play: <path d="M8 5.5l10 6.5-10 6.5z" />,
  gear: (
    <>
      <circle cx="12" cy="12" r="3.1" />
      <path d="M19.2 14.6l1.5.9-1.6 2.8-1.6-.9a6.9 6.9 0 0 1-1.7 1l-.2 1.8h-3.2l-.2-1.8a6.9 6.9 0 0 1-1.7-1l-1.6.9-1.6-2.8 1.5-.9a6.6 6.6 0 0 1 0-2l-1.5-.9 1.6-2.8 1.6.9a6.9 6.9 0 0 1 1.7-1l.2-1.8h3.2l.2 1.8a6.9 6.9 0 0 1 1.7 1l1.6-.9 1.6 2.8-1.5.9a6.6 6.6 0 0 1 0 2z" />
    </>
  ),
  refresh: (
    <>
      <path d="M20 12a8 8 0 1 1-2.6-5.9" />
      <path d="M20 4.5V10h-5.3" />
    </>
  ),
  chev: <path d="M9 6l5 6-5 6" />,
  chevDown: <path d="M6 9l6 5 6-5" />,
  plus: <path d="M12 5v14M5 12h14" />,
  spark: (
    <>
      <path d="M12 3.5l1.8 4.9 4.9 1.8-4.9 1.8L12 17l-1.8-4.9L5.3 10.2l4.9-1.8z" />
      <path d="M18.5 16.5l.8 2 2 .8-2 .8-.8 2-.8-2-2-.8 2-.8z" />
    </>
  ),
  key: (
    <>
      <circle cx="8" cy="12" r="3.5" />
      <path d="M11.5 12H21M18 12v3M15 12v2" />
    </>
  ),
  image: (
    <>
      <rect x="3" y="4.5" width="18" height="15" rx="2.5" />
      <circle cx="8.5" cy="9.5" r="1.5" />
      <path d="M4 17l4.5-5 3.5 3.5L15.5 11 20 16" />
    </>
  ),
  video: (
    <>
      <rect x="3" y="6" width="12" height="12" rx="2.5" />
      <path d="M15 10.5l6-3.5v10l-6-3.5z" />
    </>
  ),
  trash: (
    <>
      <path d="M4.5 7h15M9.5 7V4.5h5V7M6.5 7l1 13h9l1-13" />
    </>
  ),
  clock: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 7.5V12l3 2" />
    </>
  ),
  layers: (
    <>
      <path d="M12 3.5l8 4.5-8 4.5-8-4.5z" />
      <path d="M4 12.5l8 4.5 8-4.5M4 16.5l8 4.5 8-4.5" />
    </>
  ),
  download: <path d="M12 4v11M7.5 10.5L12 15l4.5-4.5M5 19.5h14" />,
  folder: <path d="M3.5 7.5A2 2 0 0 1 5.5 5.5h3.7l2 2.2h7.3a2 2 0 0 1 2 2v8.8H3.5z" />,
  back: <path d="M14 6l-6 6 6 6" />,
  check: <path d="M5 12.5l4.5 4.5L19 7.5" />,
  x: <path d="M6 6l12 12M18 6L6 18" />
}

export function Icon({ name, size = 16 }: { name: keyof typeof paths | string; size?: number }) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {paths[name] ?? paths.film}
    </svg>
  )
}

/* --------------------------------------------------------------- primitives */

export function Btn({
  children,
  onClick,
  variant = 'plain',
  size,
  disabled,
  title
}: {
  children: ReactNode
  onClick?: () => void
  variant?: 'plain' | 'primary' | 'ghost' | 'danger'
  size?: 'sm'
  disabled?: boolean
  title?: string
}) {
  return (
    <button
      type="button"
      className={['btn', variant !== 'plain' ? variant : '', size ?? ''].join(' ').trim()}
      onClick={onClick}
      disabled={disabled}
      title={title}
    >
      {children}
    </button>
  )
}

export function Seg<T extends string>({
  value,
  options,
  onChange,
  small,
  icons
}: {
  value: T
  options: { id: T; label: string }[]
  onChange: (v: T) => void
  small?: boolean
  icons?: Record<string, ReactNode>
}) {
  return (
    <div className={small ? 'seg sm' : 'seg'}>
      {options.map((o) => (
        <button key={o.id} type="button" className={o.id === value ? 'on' : ''} onClick={() => onChange(o.id)}>
          {icons?.[o.id]}
          {o.label}
        </button>
      ))}
    </div>
  )
}

export function NumberInput({
  value,
  min,
  max,
  unit,
  presets,
  width = 64,
  onChange
}: {
  value: number
  min: number
  max: number
  unit?: string
  presets?: number[]
  width?: number
  onChange: (v: number) => void
}) {
  const [text, setText] = useState(String(value))
  const [adjusted, setAdjusted] = useState(false)

  useEffect(() => {
    setText(String(value))
    setAdjusted(false)
  }, [value])

  const commit = () => {
    const n = Number(text)
    if (text.trim() === '' || !Number.isFinite(n)) {
      setText(String(value))
      setAdjusted(false)
      return
    }
    const clamped = Math.min(max, Math.max(min, Math.round(n)))
    setAdjusted(clamped !== Math.round(n))
    setText(String(clamped))
    if (clamped !== value) onChange(clamped)
  }

  return (
    <span className="numfield">
      <input
        style={{ width }}
        inputMode="numeric"
        value={text}
        onChange={(e) => setText(e.target.value.replace(/[^0-9]/g, ''))}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') (e.target as HTMLInputElement).blur()
          if (e.key === 'Escape') {
            setText(String(value))
            setAdjusted(false)
            ;(e.target as HTMLInputElement).blur()
          }
        }}
      />
      {unit && <span className="muted">{unit}</span>}
      {presets && presets.length > 0 && (
        <div className="seg sm">
          {presets.map((p) => (
            <button
              key={p}
              type="button"
              className={p === value ? 'on' : ''}
              onClick={() => {
                setAdjusted(false)
                onChange(p)
              }}
            >
              {p}
            </button>
          ))}
        </div>
      )}
      {adjusted && (
        <span className="faint" style={{ fontSize: 11 }}>
          已按 {min}–{max}
          {unit ?? ''} 调整
        </span>
      )}
    </span>
  )
}

export function Toggle({ on, onChange }: { on: boolean; onChange: (v: boolean) => void }) {
  return (
    <button type="button" className={`toggle ${on ? 'on' : ''}`} onClick={() => onChange(!on)} aria-pressed={on}>
      <span className="knob" />
    </button>
  )
}

export function Chip({
  children,
  tone,
  dot
}: {
  children: ReactNode
  tone?: 'accent' | 'green' | 'red' | 'amber' | 'sq'
  dot?: 'green' | 'amber' | 'red' | 'idle'
}) {
  return (
    <span className={['chip', tone ?? ''].join(' ').trim()}>
      {dot && <i className={`dot ${dot}`} />}
      {children}
    </span>
  )
}

export function Disc({ children, avatar, img }: { children?: ReactNode; avatar?: boolean; img?: string }) {
  return (
    <div className={`disc ${avatar ? 'avatar' : ''}`}>
      {img ? <img src={img} alt="" /> : children}
    </div>
  )
}

export function Empty({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <div className="empty">
      <div>{children}</div>
      {action}
    </div>
  )
}

export function JobStatus({ status, error }: { status: string; error?: string | null }) {
  if (status === 'running')
    return (
      <Chip>
        <i className="spin" /> 运行中
      </Chip>
    )
  if (status === 'queued') return <Chip>排队中</Chip>
  if (status === 'canceled') return <Chip tone="sq">已取消</Chip>
  if (status === 'failed') return <Chip tone="red" dot="red">{error?.slice(0, 28) ?? '失败'}</Chip>
  return (
    <Chip tone="green" dot="green">
      完成
    </Chip>
  )
}
