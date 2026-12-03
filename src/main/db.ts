import { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import fs from 'node:fs'
import type {
  Asset,
  Character,
  Scene,
  Episode,
  Job,
  JobStatus,
  JobType,
  Project,
  Shot,
  StyleId
} from '../shared/types'

let db: DatabaseSync

export function openDatabase(file: string): DatabaseSync {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  db = new DatabaseSync(file)
  db.exec('PRAGMA journal_mode = WAL;')
  db.exec(`
    CREATE TABLE IF NOT EXISTS projects (
      id TEXT PRIMARY KEY, title TEXT, logline TEXT, style TEXT,
      episode_count INTEGER, seconds INTEGER, created_at INTEGER, updated_at INTEGER,
      style_anchor_asset_id TEXT, guidance TEXT DEFAULT '', bgm TEXT
    );
    CREATE TABLE IF NOT EXISTS episodes (
      id TEXT PRIMARY KEY, project_id TEXT, idx INTEGER, title TEXT, summary TEXT,
      script TEXT, edited INTEGER DEFAULT 0, created_at INTEGER, guidance TEXT DEFAULT ''
    );
    CREATE TABLE IF NOT EXISTS scenes (
      id TEXT PRIMARY KEY, project_id TEXT, name TEXT, prompt TEXT,
      asset_id TEXT, master_asset_id TEXT, created_at INTEGER
    );
    CREATE TABLE IF NOT EXISTS characters (
      id TEXT PRIMARY KEY, project_id TEXT, name TEXT, description TEXT,
      appearance TEXT, voice TEXT DEFAULT '', ref_asset_id TEXT, style_source TEXT DEFAULT 'project', created_at INTEGER
    );
    CREATE TABLE IF NOT EXISTS shots (
      id TEXT PRIMARY KEY, project_id TEXT, episode_id TEXT, idx INTEGER, scene TEXT,
      camera TEXT, dialogue TEXT, duration INTEGER, keyframe_asset_id TEXT,
      video_asset_id TEXT, created_at INTEGER
    );
    CREATE TABLE IF NOT EXISTS assets (
      id TEXT PRIMARY KEY, project_id TEXT, owner_kind TEXT, owner_id TEXT, kind TEXT,
      path TEXT, prompt TEXT, model TEXT, created_at INTEGER, source TEXT DEFAULT 'generated'
    );
    CREATE TABLE IF NOT EXISTS jobs (
      id TEXT PRIMARY KEY, project_id TEXT, type TEXT, label TEXT, status TEXT,
      error TEXT, payload TEXT, created_at INTEGER, updated_at INTEGER
    );
    CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT);
    CREATE INDEX IF NOT EXISTS idx_episodes_project ON episodes(project_id, idx);
    CREATE INDEX IF NOT EXISTS idx_shots_episode ON shots(episode_id, idx);
  `)
  migrate(db)
  return db
}

/** additive migrations for databases created by earlier builds */
function migrate(conn: DatabaseSync): void {
  const cols = conn.prepare('PRAGMA table_info(assets)').all() as { name: string }[]
  if (!cols.some((c) => c.name === 'source')) {
    conn.exec("ALTER TABLE assets ADD COLUMN source TEXT DEFAULT 'generated'")
  }
  if (!cols.some((c) => c.name === 'note')) {
    conn.exec('ALTER TABLE assets ADD COLUMN note TEXT')
  }
  if (!cols.some((c) => c.name === 'cost')) {
    conn.exec('ALTER TABLE assets ADD COLUMN cost REAL')
  }
  if (!cols.some((c) => c.name === 'meta')) {
    conn.exec('ALTER TABLE assets ADD COLUMN meta TEXT')
  }
  const jobCols = conn.prepare('PRAGMA table_info(jobs)').all() as { name: string }[]
  if (!jobCols.some((c) => c.name === 'cost')) {
    conn.exec('ALTER TABLE jobs ADD COLUMN cost REAL')
  }
  const charCols = conn.prepare('PRAGMA table_info(characters)').all() as { name: string }[]
  if (!charCols.some((c) => c.name === 'voice')) {
    conn.exec("ALTER TABLE characters ADD COLUMN voice TEXT DEFAULT ''")
  }
  if (!charCols.some((c) => c.name === 'style_source')) {
    conn.exec("ALTER TABLE characters ADD COLUMN style_source TEXT DEFAULT 'project'")
  }
  const projCols = conn.prepare('PRAGMA table_info(projects)').all() as { name: string }[]
  if (!projCols.some((c) => c.name === 'style_anchor_asset_id')) {
    conn.exec('ALTER TABLE projects ADD COLUMN style_anchor_asset_id TEXT')
  }
  if (!projCols.some((c) => c.name === 'guidance')) {
    conn.exec("ALTER TABLE projects ADD COLUMN guidance TEXT DEFAULT ''")
  }
  if (!projCols.some((c) => c.name === 'bgm')) {
    conn.exec('ALTER TABLE projects ADD COLUMN bgm TEXT')
  }
  const shotCols = conn.prepare('PRAGMA table_info(shots)').all() as { name: string }[]
  if (!shotCols.some((c) => c.name === 'continuity')) {
    conn.exec("ALTER TABLE shots ADD COLUMN continuity TEXT DEFAULT ''")
  }
  const sceneCols = conn.prepare('PRAGMA table_info(scenes)').all() as { name: string }[]
  if (!sceneCols.some((c) => c.name === 'master_asset_id')) {
    conn.exec('ALTER TABLE scenes ADD COLUMN master_asset_id TEXT')
  }
  if (!shotCols.some((c) => c.name === 'direction')) {
    conn.exec("ALTER TABLE shots ADD COLUMN direction TEXT DEFAULT ''")
  }
  if (!shotCols.some((c) => c.name === 'scene_id')) {
    conn.exec('ALTER TABLE shots ADD COLUMN scene_id TEXT')
  }
  if (!shotCols.some((c) => c.name === 'cast')) {
    // NULL = never bound (名字推断), '[]' = 空镜
    conn.exec('ALTER TABLE shots ADD COLUMN "cast" TEXT')
  }
  const epCols = conn.prepare('PRAGMA table_info(episodes)').all() as { name: string }[]
  if (!epCols.some((c) => c.name === 'guidance')) {
    conn.exec("ALTER TABLE episodes ADD COLUMN guidance TEXT DEFAULT ''")
  }
}

export function getDb(): DatabaseSync {
  if (!db) throw new Error('database not open')
  return db
}

const now = () => Date.now()

/* ------------------------------------------------------------------ settings */

export function readSetting<T>(key: string, fallback: T): T {
  const row = getDb().prepare('SELECT value FROM settings WHERE key = ?').get(key) as
    | { value: string }
    | undefined
  if (!row) return fallback
  try {
    return JSON.parse(row.value) as T
  } catch {
    return fallback
  }
}

export function writeSetting(key: string, value: unknown): void {
  getDb()
    .prepare('INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .run(key, JSON.stringify(value))
}

/* ------------------------------------------------------------------ projects */

type ProjectRow = {
  id: string
  title: string
  logline: string
  style: string
  episode_count: number
  seconds: number
  created_at: number
  updated_at: number
  style_anchor_asset_id: string | null
  guidance: string | null
  bgm: string | null
}

const toProject = (r: ProjectRow): Project => ({
  id: r.id,
  title: r.title,
  logline: r.logline,
  style: r.style as StyleId,
  episodeCount: r.episode_count,
  secondsPerEpisode: r.seconds,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
  styleAnchorAssetId: r.style_anchor_asset_id ?? null,
  guidance: r.guidance ?? '',
  bgm: r.bgm ?? null
})

export function listProjects(): Project[] {
  const rows = getDb().prepare('SELECT * FROM projects ORDER BY updated_at DESC').all() as ProjectRow[]
  const countStmt = getDb().prepare('SELECT COUNT(*) AS n FROM episodes WHERE project_id = ?')
  const shotStmt = getDb().prepare('SELECT COUNT(*) AS n FROM shots WHERE project_id = ?')
  return rows.map((r) => {
    const p = toProject(r)
    p.episodeMade = (countStmt.get(r.id) as { n: number }).n
    p.shotCount = (shotStmt.get(r.id) as { n: number }).n
    return p
  })
}

export function getProject(id: string): Project | null {
  const row = getDb().prepare('SELECT * FROM projects WHERE id = ?').get(id) as ProjectRow | undefined
  return row ? toProject(row) : null
}

export function createProject(input: {
  title: string
  logline: string
  style: StyleId
  episodeCount: number
  secondsPerEpisode: number
}): Project {
  const id = randomUUID()
  const t = now()
  getDb()
    .prepare(
      'INSERT INTO projects(id, title, logline, style, episode_count, seconds, created_at, updated_at) VALUES(?,?,?,?,?,?,?,?)'
    )
    .run(id, input.title, input.logline, input.style, input.episodeCount, input.secondsPerEpisode, t, t)
  return getProject(id)!
}

export function touchProject(id: string): void {
  getDb().prepare('UPDATE projects SET updated_at = ? WHERE id = ?').run(now(), id)
}

export function updateProject(id: string, patch: Partial<Project>): Project {
  const cur = getProject(id)
  if (!cur) throw new Error('project not found')
  getDb()
    .prepare(
      'UPDATE projects SET title = ?, logline = ?, style = ?, episode_count = ?, seconds = ?, guidance = ?, bgm = ?, updated_at = ? WHERE id = ?'
    )
    .run(
      patch.title ?? cur.title,
      patch.logline ?? cur.logline,
      patch.style ?? cur.style,
      patch.episodeCount ?? cur.episodeCount,
      patch.secondsPerEpisode ?? cur.secondsPerEpisode,
      patch.guidance ?? cur.guidance ?? '',
      patch.bgm !== undefined ? patch.bgm : (cur.bgm ?? null),
      now(),
      id
    )
  return getProject(id)!
}

/** one picture the whole project points at for its look */
export function setStyleAnchor(projectId: string, assetId: string | null): Project {
  getDb().prepare('UPDATE projects SET style_anchor_asset_id = ?, updated_at = ? WHERE id = ?').run(assetId, now(), projectId)
  return getProject(projectId)!
}

export function deleteProject(id: string): void {
  const stmt = (sql: string) => getDb().prepare(sql).run(id)
  stmt('DELETE FROM jobs WHERE project_id = ?')
  stmt('DELETE FROM assets WHERE project_id = ?')
  stmt('DELETE FROM shots WHERE project_id = ?')
  stmt('DELETE FROM characters WHERE project_id = ?')
  stmt('DELETE FROM scenes WHERE project_id = ?')
  stmt('DELETE FROM episodes WHERE project_id = ?')
  stmt('DELETE FROM projects WHERE id = ?')
}

/* ------------------------------------------------------------------ episodes */

type EpisodeRow = {
  id: string
  project_id: string
  idx: number
  title: string
  summary: string
  script: string
  edited: number
  created_at: number
  guidance: string | null
}

const toEpisode = (r: EpisodeRow): Episode => ({
  id: r.id,
  projectId: r.project_id,
  idx: r.idx,
  title: r.title,
  summary: r.summary,
  script: r.script,
  edited: r.edited,
  guidance: r.guidance ?? '',
  createdAt: r.created_at
})

/** guidance is not part of the script: editing it must not flag the script as edited */
export function updateEpisodeGuidance(id: string, guidance: string): Episode {
  getDb().prepare('UPDATE episodes SET guidance = ? WHERE id = ?').run(guidance, id)
  const ep = getEpisode(id)
  if (ep) touchProject(ep.projectId)
  return ep!
}

export function listEpisodes(projectId: string): Episode[] {
  const rows = getDb()
    .prepare('SELECT * FROM episodes WHERE project_id = ? ORDER BY idx ASC')
    .all(projectId) as EpisodeRow[]
  const c = getDb().prepare('SELECT COUNT(*) AS n FROM shots WHERE episode_id = ?')
  return rows.map((r) => {
    const e = toEpisode(r)
    e.shotCount = (c.get(r.id) as { n: number }).n
    return e
  })
}

export function getEpisode(id: string): Episode | null {
  const row = getDb().prepare('SELECT * FROM episodes WHERE id = ?').get(id) as EpisodeRow | undefined
  return row ? toEpisode(row) : null
}

export function upsertEpisode(input: {
  id?: string
  projectId: string
  idx: number
  title: string
  summary: string
  script: string
  edited?: number
}): Episode {
  if (input.id) {
    getDb()
      .prepare('UPDATE episodes SET title = ?, summary = ?, script = ?, edited = ? WHERE id = ?')
      .run(input.title, input.summary, input.script, input.edited ?? 0, input.id)
    return getEpisode(input.id)!
  }
  const existing = getDb()
    .prepare('SELECT id FROM episodes WHERE project_id = ? AND idx = ?')
    .get(input.projectId, input.idx) as { id: string } | undefined
  if (existing) {
    getDb()
      .prepare('UPDATE episodes SET title = ?, summary = ?, script = ?, edited = ? WHERE id = ?')
      .run(input.title, input.summary, input.script, input.edited ?? 0, existing.id)
    return getEpisode(existing.id)!
  }
  const id = randomUUID()
  getDb()
    .prepare(
      'INSERT INTO episodes(id, project_id, idx, title, summary, script, edited, created_at) VALUES(?,?,?,?,?,?,?,?)'
    )
    .run(id, input.projectId, input.idx, input.title, input.summary, input.script, input.edited ?? 0, now())
  touchProject(input.projectId)
  return getEpisode(id)!
}

export function updateEpisode(id: string, patch: Partial<Episode>): Episode {
  const cur = getEpisode(id)
  if (!cur) throw new Error('episode not found')
  getDb()
    .prepare('UPDATE episodes SET title = ?, summary = ?, script = ?, edited = ? WHERE id = ?')
    .run(
      patch.title ?? cur.title,
      patch.summary ?? cur.summary,
      patch.script ?? cur.script,
      patch.edited ?? cur.edited,
      id
    )
  touchProject(cur.projectId)
  return getEpisode(id)!
}

export function deleteEpisodes(projectId: string): void {
  getDb().prepare('DELETE FROM episodes WHERE project_id = ?').run(projectId)
}

/* -------------------------------------------------------------------- scenes */

type SceneRow = {
  id: string
  project_id: string
  name: string
  prompt: string
  asset_id: string | null
  master_asset_id: string | null
  created_at: number
}

const toScene = (r: SceneRow): Scene => ({
  id: r.id,
  projectId: r.project_id,
  name: r.name,
  prompt: r.prompt,
  assetId: r.asset_id,
  masterAssetId: r.master_asset_id ?? null,
  createdAt: r.created_at
})

export function listScenes(projectId: string): Scene[] {
  return (getDb()
    .prepare('SELECT * FROM scenes WHERE project_id = ? ORDER BY created_at ASC')
    .all(projectId) as SceneRow[]).map(toScene)
}

export function getScene(id: string): Scene | null {
  const row = getDb().prepare('SELECT * FROM scenes WHERE id = ?').get(id) as SceneRow | undefined
  return row ? toScene(row) : null
}

/** one row per (project, name): re-breaking the board must not duplicate locations */
export function upsertScene(input: { projectId: string; name: string; prompt?: string }): Scene {
  const existing = getDb()
    .prepare('SELECT * FROM scenes WHERE project_id = ? AND name = ?')
    .get(input.projectId, input.name) as SceneRow | undefined
  if (existing) {
    if (input.prompt && input.prompt !== existing.prompt) {
      getDb().prepare('UPDATE scenes SET prompt = ? WHERE id = ?').run(input.prompt, existing.id)
    }
    return getScene(existing.id)!
  }
  const id = randomUUID()
  getDb()
    .prepare('INSERT INTO scenes(id, project_id, name, prompt, asset_id, created_at) VALUES(?,?,?,?,NULL,?)')
    .run(id, input.projectId, input.name, input.prompt ?? '', now())
  return getScene(id)!
}

export function setSceneAsset(sceneId: string, assetId: string | null): void {
  getDb().prepare('UPDATE scenes SET asset_id = ? WHERE id = ?').run(assetId, sceneId)
}

export function setSceneMaster(sceneId: string, assetId: string | null): void {
  getDb().prepare('UPDATE scenes SET master_asset_id = ? WHERE id = ?').run(assetId, sceneId)
}

export function deleteScenes(projectId: string): void {
  getDb().prepare('DELETE FROM scenes WHERE project_id = ?').run(projectId)
}

/* ---------------------------------------------------------------- characters */

type CharacterRow = {
  id: string
  project_id: string
  name: string
  description: string
  appearance: string
  voice: string | null
  ref_asset_id: string | null
  style_source: string | null
  created_at: number
}

const toCharacter = (r: CharacterRow): Character => ({
  id: r.id,
  projectId: r.project_id,
  name: r.name,
  description: r.description,
  appearance: r.appearance,
  voice: r.voice ?? '',
  refAssetId: r.ref_asset_id,
  styleSource: (r.style_source as Character['styleSource']) ?? 'project',
  createdAt: r.created_at
})

export function listCharacters(projectId: string): Character[] {
  const rows = getDb()
    .prepare('SELECT * FROM characters WHERE project_id = ? ORDER BY created_at ASC')
    .all(projectId) as CharacterRow[]
  return rows.map((r) => {
    const c = toCharacter(r)
    c.candidates = listAssets('character', c.id).filter((a) => a.kind === 'image')
    return c
  })
}

export function upsertCharacter(input: {
  id?: string
  projectId: string
  name: string
  description: string
  appearance: string
  voice?: string
  styleSource?: 'project' | 'reference'
}): Character {
  if (input.id) {
    // only touch the look-source when the caller actually states one
    if (input.voice !== undefined) {
      getDb().prepare('UPDATE characters SET voice = ? WHERE id = ?').run(input.voice, input.id)
    }
    if (input.styleSource) {
      getDb()
        .prepare('UPDATE characters SET name = ?, description = ?, appearance = ?, style_source = ? WHERE id = ?')
        .run(input.name, input.description, input.appearance, input.styleSource, input.id)
    } else {
      getDb()
        .prepare('UPDATE characters SET name = ?, description = ?, appearance = ? WHERE id = ?')
        .run(input.name, input.description, input.appearance, input.id)
    }
    return listCharacters(input.projectId).find((c) => c.id === input.id)!
  }
  const existing = getDb()
    .prepare('SELECT id FROM characters WHERE project_id = ? AND name = ?')
    .get(input.projectId, input.name) as { id: string } | undefined
  if (existing) {
    // a re-extraction that comes back thinner must not wipe what the user already has
    const cur = getCharacter(existing.id)
    getDb()
      .prepare('UPDATE characters SET description = ?, appearance = ? WHERE id = ?')
      .run(
        input.description || cur?.description || '',
        input.appearance || cur?.appearance || '',
        existing.id
      )
    return listCharacters(input.projectId).find((c) => c.id === existing.id)!
  }
  const id = randomUUID()
  getDb()
    .prepare(
      'INSERT INTO characters(id, project_id, name, description, appearance, ref_asset_id, created_at) VALUES(?,?,?,?,?,NULL,?)'
    )
    .run(id, input.projectId, input.name, input.description, input.appearance, now())
  touchProject(input.projectId)
  return listCharacters(input.projectId).find((c) => c.id === id)!
}

export function getCharacter(id: string): Character | null {
  const row = getDb().prepare('SELECT * FROM characters WHERE id = ?').get(id) as CharacterRow | undefined
  if (!row) return null
  const c = toCharacter(row)
  c.candidates = listAssets('character', c.id).filter((a) => a.kind === 'image')
  return c
}

export function pickCharacterImage(characterId: string, assetId: string): void {
  getDb().prepare('UPDATE characters SET ref_asset_id = ? WHERE id = ?').run(assetId, characterId)
}

export function clearCharacterRef(characterId: string): void {
  getDb().prepare('UPDATE characters SET ref_asset_id = NULL WHERE id = ?').run(characterId)
}

export function deleteCharacters(projectId: string): void {
  getDb().prepare('DELETE FROM characters WHERE project_id = ?').run(projectId)
}

/* --------------------------------------------------------------------- shots */

type ShotRow = {
  id: string
  project_id: string
  episode_id: string
  idx: number
  scene: string
  camera: string
  dialogue: string
  duration: number
  keyframe_asset_id: string | null
  video_asset_id: string | null
  cast: string | null
  scene_id: string | null
  direction: string | null
  continuity: string | null
  created_at: number
}

function parseCast(raw: string | null | undefined): string[] | null {
  if (raw === null || raw === undefined || raw === '') return null
  try {
    const v = JSON.parse(raw)
    return Array.isArray(v) ? v.map(String) : null
  } catch {
    return null
  }
}

const toShot = (r: ShotRow): Shot => ({
  id: r.id,
  projectId: r.project_id,
  episodeId: r.episode_id,
  idx: r.idx,
  scene: r.scene,
  camera: r.camera,
  dialogue: r.dialogue,
  duration: r.duration,
  keyframeAssetId: r.keyframe_asset_id,
  videoAssetId: r.video_asset_id,
  cast: parseCast(r.cast),
  sceneId: r.scene_id ?? null,
  direction: r.direction ?? '',
  continuity: r.continuity ?? '',
  createdAt: r.created_at
})

export function listShots(episodeId: string): Shot[] {
  const rows = getDb()
    .prepare('SELECT * FROM shots WHERE episode_id = ? ORDER BY idx ASC')
    .all(episodeId) as ShotRow[]
  return rows.map(toShot)
}

export function listShotsByProject(projectId: string): Shot[] {
  const rows = getDb()
    .prepare('SELECT * FROM shots WHERE project_id = ? ORDER BY episode_id ASC, idx ASC')
    .all(projectId) as ShotRow[]
  return rows.map(toShot)
}

export function getShot(id: string): Shot | null {
  const row = getDb().prepare('SELECT * FROM shots WHERE id = ?').get(id) as ShotRow | undefined
  return row ? toShot(row) : null
}

export function replaceShots(episodeId: string, projectId: string, drafts: Omit<Shot, 'id' | 'createdAt' | 'projectId' | 'episodeId' | 'idx'>[]): Shot[] {
  getDb().prepare('DELETE FROM shots WHERE episode_id = ?').run(episodeId)
  const insert = getDb().prepare(
    'INSERT INTO shots(id, project_id, episode_id, idx, scene, camera, dialogue, duration, keyframe_asset_id, video_asset_id, "cast", scene_id, direction, continuity, created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)'
  )
  drafts.forEach((d, i) => {
    insert.run(
      randomUUID(),
      projectId,
      episodeId,
      i + 1,
      d.scene,
      d.camera,
      d.dialogue,
      d.duration,
      null,
      null,
      d.cast === null || d.cast === undefined ? null : JSON.stringify(d.cast),
      d.sceneId ?? null,
      d.direction ?? '',
      d.continuity ?? '',
      now()
    )
  })
  touchProject(projectId)
  return listShots(episodeId)
}

export function updateShot(id: string, patch: Partial<Shot>): Shot {
  const cur = getShot(id)
  if (!cur) throw new Error('shot not found')
  const cast = patch.cast === undefined ? cur.cast : patch.cast
  getDb()
    .prepare(
      'UPDATE shots SET scene = ?, camera = ?, dialogue = ?, duration = ?, keyframe_asset_id = ?, video_asset_id = ?, "cast" = ?, scene_id = ?, direction = ?, continuity = ? WHERE id = ?'
    )
    .run(
      patch.scene ?? cur.scene,
      patch.camera ?? cur.camera,
      patch.dialogue ?? cur.dialogue,
      patch.duration ?? cur.duration,
      patch.keyframeAssetId === undefined ? cur.keyframeAssetId : patch.keyframeAssetId,
      patch.videoAssetId === undefined ? cur.videoAssetId : patch.videoAssetId,
      cast === null ? null : JSON.stringify(cast),
      patch.sceneId === undefined ? cur.sceneId : patch.sceneId,
      patch.direction ?? cur.direction ?? '',
      patch.continuity ?? cur.continuity ?? '',
      id
    )
  touchProject(cur.projectId)
  return getShot(id)!
}

export function deleteShot(id: string): void {
  const shot = getShot(id)
  getDb().prepare('DELETE FROM shots WHERE id = ?').run(id)
  if (shot) {
    const rest = listShots(shot.episodeId)
    const upd = getDb().prepare('UPDATE shots SET idx = ? WHERE id = ?')
    rest.forEach((s, i) => upd.run(i + 1, s.id))
  }
}

/* -------------------------------------------------------------------- assets */

type AssetRow = {
  id: string
  project_id: string
  owner_kind: string
  owner_id: string
  kind: string
  path: string
  prompt: string
  model: string
  created_at: number
  source: string | null
  note: string | null
  cost: number | null
  meta: string | null
}

const toAsset = (r: AssetRow): Asset => ({
  id: r.id,
  projectId: r.project_id,
  ownerKind: r.owner_kind as Asset['ownerKind'],
  ownerId: r.owner_id,
  kind: r.kind as Asset['kind'],
  path: r.path,
  url: `media://local/${r.path}`,
  prompt: r.prompt,
  model: r.model,
  source: (r.source as Asset['source']) ?? 'generated',
  note: r.note ?? undefined,
  meta: r.meta ? safeParse(r.meta) : undefined,
  createdAt: r.created_at
})

export function listAssets(ownerKind: string, ownerId: string): Asset[] {
  const rows = getDb()
    .prepare('SELECT * FROM assets WHERE owner_kind = ? AND owner_id = ? ORDER BY created_at DESC')
    .all(ownerKind, ownerId) as AssetRow[]
  return rows.map(toAsset)
}

/** reference clips the user attached to one shot, in the order they were attached */
export function listRefVideos(shotId: string): Asset[] {
  const rows = getDb()
    .prepare("SELECT * FROM assets WHERE owner_kind = 'shot-ref' AND owner_id = ? ORDER BY created_at ASC")
    .all(shotId) as AssetRow[]
  return rows.map(toAsset)
}

export function listProjectAssets(projectId: string): Asset[] {
  const rows = getDb()
    .prepare('SELECT * FROM assets WHERE project_id = ? ORDER BY created_at ASC')
    .all(projectId) as AssetRow[]
  return rows.map(toAsset)
}

export function getAsset(id: string): Asset | null {
  const row = getDb().prepare('SELECT * FROM assets WHERE id = ?').get(id) as AssetRow | undefined
  return row ? toAsset(row) : null
}

export function insertAsset(input: {
  projectId: string
  ownerKind: Asset['ownerKind']
  ownerId: string
  kind: Asset['kind']
  path: string
  prompt: string
  model: string
  source?: 'generated' | 'upload'
  note?: string
  meta?: Record<string, unknown>
}): Asset {
  const id = randomUUID()
  getDb()
    .prepare(
      'INSERT INTO assets(id, project_id, owner_kind, owner_id, kind, path, prompt, model, created_at, source, note, meta) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)'
    )
    .run(
      id,
      input.projectId,
      input.ownerKind,
      input.ownerId,
      input.kind,
      input.path,
      input.prompt,
      input.model,
      now(),
      input.source ?? 'generated',
      input.note ?? null,
      input.meta ? JSON.stringify(input.meta) : null
    )
  return getAsset(id)!
}

/**
 * Shot pictures / clips whose owning shot no longer exists. Some of them are still
 * referenced by a live shot (carried over by a storyboard rebuild) — those need
 * re-owning, the rest are debris.
 */
export function listShotAssetsWithoutLiveOwner(projectId: string): Asset[] {
  const rows = getDb()
    .prepare(
      `SELECT * FROM assets WHERE project_id = ? AND owner_kind IN ('shot','shot-video','shot-ref')
        AND owner_id NOT IN (SELECT id FROM shots)`
    )
    .all(projectId) as AssetRow[]
  return rows.map(toAsset)
}

/** an asset carried over to another shot must say so, or lookups by owner miss it */
export function reassignAssetOwner(
  assetId: string,
  ownerId: string,
  ownerKind: 'shot' | 'shot-video' | 'shot-ref'
): void {
  getDb().prepare('UPDATE assets SET owner_id = ?, owner_kind = ? WHERE id = ?').run(ownerId, ownerKind, assetId)
}

export function deleteAsset(id: string): Asset | null {
  const asset = getAsset(id)
  if (asset) getDb().prepare('DELETE FROM assets WHERE id = ?').run(id)
  return asset
}

/* ---------------------------------------------------------------------- jobs */

type JobRow = {
  id: string
  project_id: string
  type: string
  label: string
  status: string
  error: string | null
  payload: string
  created_at: number
  updated_at: number
  cost: number | null
}

const toJob = (r: JobRow): Job => ({
  id: r.id,
  projectId: r.project_id,
  type: r.type as JobType,
  label: r.label,
  status: r.status as JobStatus,
  error: r.error,
  payload: safeParse(r.payload),
  createdAt: r.created_at,
  updatedAt: r.updated_at
})

function safeParse(s: string): Record<string, unknown> {
  try {
    return JSON.parse(s)
  } catch {
    return {}
  }
}

export function createJob(input: {
  projectId: string
  type: JobType
  label: string
  payload: Record<string, unknown>
}): Job {
  const id = randomUUID()
  const t = now()
  getDb()
    .prepare(
      'INSERT INTO jobs(id, project_id, type, label, status, error, payload, created_at, updated_at) VALUES(?,?,?,?,?,NULL,?,?,?)'
    )
    .run(id, input.projectId, input.type, input.label, 'queued', JSON.stringify(input.payload), t, t)
  return getJob(id)!
}

export function getJob(id: string): Job | null {
  const row = getDb().prepare('SELECT * FROM jobs WHERE id = ?').get(id) as JobRow | undefined
  return row ? toJob(row) : null
}

export function listJobs(projectId?: string): Job[] {
  const rows = (
    projectId
      ? getDb().prepare('SELECT * FROM jobs WHERE project_id = ? ORDER BY created_at DESC').all(projectId)
      : getDb().prepare('SELECT * FROM jobs ORDER BY created_at DESC').all()
  ) as JobRow[]
  return rows.map(toJob)
}

export function setJobStatus(id: string, status: JobStatus, error: string | null = null): void {
  getDb().prepare('UPDATE jobs SET status = ?, error = ?, updated_at = ? WHERE id = ?').run(status, error, now(), id)
}

/** A job left in `running` by a quit/crash would spin forever: no worker owns it. */
export function failInterruptedJobs(reason: string): number {
  const rows = getDb().prepare("SELECT id, project_id FROM jobs WHERE status = 'running'").all() as {
    id: string
    project_id: string
  }[]
  const stmt = getDb().prepare("UPDATE jobs SET status = 'failed', error = ?, updated_at = ? WHERE id = ?")
  for (const r of rows) stmt.run(reason, now(), r.id)
  return rows.length
}

export function nextQueuedJob(options: { types?: JobType[]; excludeTypes?: JobType[] } = {}): Job | null {
  const where = ["status = 'queued'"]
  const params: string[] = []
  if (options.types?.length) {
    where.push(`type IN (${options.types.map(() => '?').join(',')})`)
    params.push(...options.types)
  }
  if (options.excludeTypes?.length) {
    where.push(`type NOT IN (${options.excludeTypes.map(() => '?').join(',')})`)
    params.push(...options.excludeTypes)
  }
  const row = getDb()
    .prepare(`SELECT * FROM jobs WHERE ${where.join(' AND ')} ORDER BY created_at ASC LIMIT 1`)
    .get(...params) as JobRow | undefined
  return row ? toJob(row) : null
}

/** 单条任务删掉：失败又不想重跑的、或历史里的一堆噪音 */
export function deleteJob(id: string): Job | null {
  const job = getJob(id)
  if (job) getDb().prepare('DELETE FROM jobs WHERE id = ?').run(id)
  return job
}

export function clearFinishedJobs(projectId?: string): void {
  if (projectId)
    getDb().prepare("DELETE FROM jobs WHERE status IN ('done','failed','canceled') AND project_id = ?").run(projectId)
  else getDb().prepare("DELETE FROM jobs WHERE status IN ('done','failed','canceled')").run()
}

