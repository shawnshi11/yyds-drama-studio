import { contextBridge, ipcRenderer } from 'electron'
import type {
  AppInfo,
  Asset,
  Character,
  Episode,
  Job,
  Project,
  ProjectBundle,
  ProviderSettings,
  Shot,
  StyleId,
  KeySlot,
  StudioApi,
  GatewayModel,
  ModelRole
} from '../shared/types'

const invoke = ipcRenderer.invoke.bind(ipcRenderer)

function on<T>(channel: string, cb: (payload: T) => void): () => void {
  const handler = (_e: unknown, payload: T) => cb(payload)
  ipcRenderer.on(channel, handler as never)
  return () => ipcRenderer.removeListener(channel, handler as never)
}

const api: StudioApi = {
  info: () => invoke('app:info') as Promise<AppInfo>,
  settings: {
    get: () => invoke('settings:get') as Promise<ProviderSettings>,
    save: (patch: unknown) => invoke('settings:save', patch) as Promise<unknown>,
    setKey: (slot: KeySlot, secret: string) => invoke('settings:setKey', slot, secret) as Promise<boolean>,
    test: (slot: KeySlot) => invoke('settings:test', slot) as Promise<string>,
    importGateway: (input: { baseUrl: string; key?: string }) =>
      invoke('settings:importGateway', input) as Promise<{
        site: string
        models: GatewayModel[]
        applied: Record<ModelRole, string>
        warning?: string
      }>
  },
  projects: {
    list: () => invoke('projects:list') as Promise<Project[]>,
    setBgm: (id: string, file: { name: string; dataUrl: string } | null) =>
      invoke('projects:setBgm', id, file) as Promise<Project>,
    get: (id: string) => invoke('projects:get', id) as Promise<Project | null>,
    create: (input: {
      title: string
      logline: string
      style: StyleId
      episodeCount: number
      secondsPerEpisode: number
    }) => invoke('projects:create', input) as Promise<Project>,
    update: (id: string, patch: Partial<Project>) => invoke('projects:update', id, patch) as Promise<Project>,
    remove: (id: string) => invoke('projects:delete', id) as Promise<void>,
    setStyleAnchor: (id: string, assetId: string | null) =>
      invoke('projects:styleAnchor', id, assetId) as Promise<Project>,
    bundle: (id: string) => invoke('bundle:get', id) as Promise<ProjectBundle>
  },
  episodes: {
    update: (id: string, patch: Partial<Episode>) => invoke('episodes:update', id, patch) as Promise<Episode>,
    guidance: (id: string, text: string) => invoke('episodes:guidance', id, text) as Promise<Episode>,
    outline: (projectId: string) => invoke('episodes:outline', projectId) as Promise<Job>,
    script: (projectId: string, episodeId: string) =>
      invoke('episodes:script', projectId, episodeId) as Promise<Job>,
    rewrite: (projectId: string, episodeId: string, raw: string) =>
      invoke('episodes:rewrite', projectId, episodeId, raw) as Promise<Job>
  },
  scenes: {
    images: (projectId: string, sceneId: string) =>
      invoke('scenes:image', projectId, sceneId) as Promise<Job>,
    master: (projectId: string, sceneId: string) =>
      invoke('scenes:master', projectId, sceneId) as Promise<Job>
  },
  characters: {
    extract: (projectId: string, episodeId?: string) =>
      invoke('characters:extract', projectId, episodeId) as Promise<Job>,
    update: (projectId: string, input: Partial<Character> & { name: string; description: string; appearance: string }) =>
      invoke('characters:update', projectId, input) as Promise<Character>,
    images: (projectId: string, characterId: string, variants = 4) =>
      invoke('characters:images', projectId, characterId, variants) as Promise<Job>,
    pick: (characterId: string, assetId: string) => invoke('characters:pick', characterId, assetId) as Promise<void>,
    upload: (projectId: string, characterId: string, file: { name: string; dataUrl: string }) =>
      invoke('characters:upload', projectId, characterId, file) as Promise<Asset>,
    removeAsset: (assetId: string) => invoke('characters:removeAsset', assetId) as Promise<void>
  },
  shots: {
    list: (episodeId: string) => invoke('shots:list', episodeId) as Promise<Shot[]>,
    breakdown: (projectId: string, episodeId: string) =>
      invoke('shots:breakdown', projectId, episodeId) as Promise<Job>,
    update: (id: string, patch: Partial<Shot>) => invoke('shots:update', id, patch) as Promise<Shot>,
    keyframe: (projectId: string, shotId: string) => invoke('shots:keyframe', projectId, shotId) as Promise<Job>,
    video: (projectId: string, shotId: string) => invoke('shots:video', projectId, shotId) as Promise<Job>,
    keyframes: (projectId: string, shotIds: string[]) =>
      invoke('shots:keyframes', projectId, shotIds) as Promise<number>,
    videos: (projectId: string, shotIds: string[]) => invoke('shots:videos', projectId, shotIds) as Promise<number>,
    uploadRefVideo: (projectId: string, shotId: string, file: { name: string; dataUrl: string }) =>
      invoke('shots:uploadRefVideo', projectId, shotId, file) as Promise<Asset>,
    pickRefVideo: (projectId: string, shotId: string, assetId: string) =>
      invoke('shots:pickRefVideo', projectId, shotId, assetId) as Promise<Asset>,
    removeRefVideo: (assetId: string) => invoke('shots:removeRefVideo', assetId) as Promise<void>
  },
  jobs: {
    list: (projectId?: string) => invoke('jobs:list', projectId) as Promise<Job[]>,
    retry: (id: string) => invoke('jobs:retry', id) as Promise<void>,
    clear: (projectId?: string) => invoke('jobs:clear', projectId) as Promise<void>,
    remove: (id: string) => invoke('jobs:delete', id) as Promise<boolean>,
    cancel: (id: string) => invoke('jobs:cancel', id) as Promise<void>,
    cancelMany: (ids: string[]) => invoke('jobs:cancelMany', ids) as Promise<number>
  },
  exporter: {
    timeline: (projectId: string, episodeId?: string, subtitles?: boolean, voice?: boolean) =>
      invoke('export:timeline', projectId, episodeId, subtitles, voice) as Promise<Job>
  },
  assets: {
    insert: (input: {
      projectId: string
      ownerKind: Asset['ownerKind']
      ownerId: string
      kind: Asset['kind']
      path: string
      prompt: string
      model: string
    }) => invoke('assets:insert', input) as Promise<Asset>
  },
  ...(process.env.STUDIO_SHOT_DIR ? { debugCapture: (name: string) => invoke('debug:capture', name) as Promise<boolean> } : {}),
  reveal: (target: string) =>
    invoke('media:reveal', target) as Promise<{ ok: boolean; abs: string }>,
  openFile: (target: string) =>
    invoke('media:open', target) as Promise<{ ok: boolean; abs: string; error?: string }>,
  onJobChanged: (cb: (job: Job) => void) => on<Job>('jobs:changed', cb),
  onDataChanged: (cb: (projectId: string) => void) => on<string>('data:changed', cb),
  onExportDone: (cb: (payload: {
    projectId: string
    path: string
    segments: number
    cues?: number
    srt?: string | null
    burned?: boolean
    burnedSkipped?: boolean
  }) => void) => on('export:done', cb)
}

contextBridge.exposeInMainWorld('studio', api)
