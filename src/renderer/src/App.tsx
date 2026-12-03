import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Icon } from './components/ui'
import { ProjectsPage } from './pages/Projects'
import { ProjectPage } from './pages/Project'
import { JobsPage } from './pages/Jobs'
import { SettingsPage } from './pages/Settings'
import type { Job, Project } from '../../shared/types'

export type Route =
  | { name: 'projects' }
  | { name: 'jobs' }
  | { name: 'settings' }
  | { name: 'project'; id: string }

export interface ToastState {
  text: string
  bad?: boolean
}

export function App() {
  const [route, setRoute] = useState<Route>({ name: 'projects' })
  const [projects, setProjects] = useState<Project[]>([])
  const [jobs, setJobs] = useState<Job[]>([])
  const [toast, setToast] = useState<ToastState | null>(null)
  const toastTimer = useRef<number | null>(null)

  const flash = useCallback((text: string, bad = false) => {
    setToast({ text, bad })
    if (toastTimer.current) window.clearTimeout(toastTimer.current)
    toastTimer.current = window.setTimeout(() => setToast(null), 3600)
  }, [])

  const reloadProjects = useCallback(async () => {
    setProjects(await window.studio.projects.list())
  }, [])

  const reloadJobs = useCallback(async () => {
    setJobs(await window.studio.jobs.list())
  }, [])

  useEffect(() => {
    document.getElementById('main')?.scrollTo({ top: 0 })
  }, [route])

  useEffect(() => {
    reloadProjects()
    reloadJobs()
    const stops = [
      window.studio.onJobChanged(() => {
        reloadJobs()
      }),
      window.studio.onDataChanged(() => {
        reloadProjects()
      })
    ]
    const timer = window.setInterval(reloadJobs, 2500)
    return () => {
      stops.forEach((s) => s())
      window.clearInterval(timer)
    }
  }, [reloadJobs, reloadProjects])

  const activeJobs = useMemo(() => jobs.filter((j) => j.status === 'running' || j.status === 'queued'), [jobs])
  const failedJobs = useMemo(() => jobs.filter((j) => j.status === 'failed'), [jobs])

  const currentProject =
    route.name === 'project' ? projects.find((p) => p.id === route.id) : undefined

  const nav: { id: 'projects' | 'jobs'; label: string; icon: string }[] = [
    { id: 'projects', label: '项目', icon: 'film' },
    { id: 'jobs', label: '任务', icon: 'clock' }
  ]

  return (
    <div className="app">
      <header className="bar">
        <div className="brand">
          <svg className="mark" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
            <rect x="2.5" y="5" width="19" height="14" rx="3" />
            <path d="M7.2 5v14M16.8 5v14M2.5 9.2h4.7M2.5 14.8h4.7M16.8 9.2h4.7M16.8 14.8h4.7" />
            <path d="M10.4 9.6l4 2.4-4 2.4z" />
          </svg>
          <span>yyds短剧工厂</span>
          {currentProject && (
            <span className="crumb">
              <span className="sep">/</span>
              <span>{currentProject.title}</span>
            </span>
          )}
        </div>

        <nav className="seg" aria-label="主导航">
          {nav.map((n) => (
            <button
              key={n.id}
              type="button"
              className={route.name === n.id ? 'on' : ''}
              onClick={() => setRoute({ name: n.id } as Route)}
            >
              <span className="nav-ic">
                <Icon name={n.icon} size={15} />
              </span>
              {n.label}
              {n.id === 'jobs' && activeJobs.length > 0 ? ` ${activeJobs.length}` : ''}
            </button>
          ))}
        </nav>

        <div className="actions">
          <button
            type="button"
            className="icon-btn"
            title="任务队列"
            onClick={() => setRoute({ name: 'jobs' })}
          >
            <Icon name="layers" size={16} />
            {activeJobs.length > 0 && <span className="badge">{activeJobs.length}</span>}
            {activeJobs.length === 0 && failedJobs.length > 0 && <span className="badge" style={{ background: 'var(--red)' }}>!</span>}
          </button>
          <button
            type="button"
            className="icon-btn"
            title="刷新"
            onClick={() => {
              reloadProjects()
              reloadJobs()
              flash('已刷新')
            }}
          >
            <Icon name="refresh" size={16} />
          </button>
          <button
            type="button"
            className="icon-btn"
            title="设置"
            onClick={() => setRoute({ name: 'settings' })}
            style={route.name === 'settings' ? { background: 'var(--pill)', color: 'var(--fg)' } : undefined}
          >
            <Icon name="gear" size={16} />
          </button>
        </div>
      </header>

      <main id="main">
        {route.name === 'projects' && (
          <ProjectsPage
            projects={projects}
            refresh={reloadProjects}
            onOpen={(id) => setRoute({ name: 'project', id })}
            flash={flash}
          />
        )}
        {route.name === 'project' && currentProject && (
          <ProjectPage
            key={currentProject.id}
            project={currentProject}
            jobs={jobs.filter((j) => j.projectId === currentProject.id)}
            refreshProjects={reloadProjects}
            flash={flash}
          />
        )}
        {route.name === 'project' && !currentProject && (
          <div className="wrap">
            <p className="hint">项目不存在或已被删除。</p>
          </div>
        )}
        {route.name === 'jobs' && (
          <JobsPage
            jobs={jobs}
            projects={projects}
            refresh={() => {
              reloadJobs()
              reloadProjects()
            }}
            flash={flash}
          />
        )}
        {route.name === 'settings' && <SettingsPage flash={flash} />}
      </main>

      {toast && (
        <div className={`toast ${toast.bad ? 'bad' : ''}`}>
          <Icon name={toast.bad ? 'x' : 'check'} size={14} />
          {toast.text}
        </div>
      )}
    </div>
  )
}
