import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  labelRefs,
  matchCast,
  orderShots,
  planVideo,
  resolveCast,
  resolveDialect,
  taskLabel,
  type VideoPlanInput
} from '../src/shared/video.ts'

const base: VideoPlanInput = {
  dialect: 'omni',
  hasKeyframe: false,
  refCount: 0,
  refVideoCount: 0,
  requestedDuration: 5,
  cap: 10
}

test('omni：一张图就是首帧', () => {
  const plan = planVideo({ ...base, hasKeyframe: true })
  assert.equal(plan.task, 'image_to_video')
  assert.equal(plan.images, 1)
  assert.equal(plan.duration, 5)
})

test('omni：首帧 + 1 张参考图凑不到 3 张，宁可只发首帧', () => {
  const plan = planVideo({ ...base, hasKeyframe: true, refCount: 1 })
  assert.equal(plan.task, 'image_to_video')
  assert.equal(plan.images, 1)
  assert.equal(plan.refsUsed, 0)
  assert.equal(plan.refsDropped, 1)
  assert.ok(plan.notes.some((n) => n.includes('3 张以上')))
})

test('omni：凑够 3 张才走参考图生成', () => {
  const plan = planVideo({ ...base, hasKeyframe: true, refCount: 2 })
  assert.equal(plan.task, 'reference_to_video')
  assert.equal(plan.images, 3)
  assert.equal(plan.refsUsed, 2)
})

test('omni：上限 6 张，先丢参考图，绝不丢首帧', () => {
  const plan = planVideo({ ...base, hasKeyframe: true, refCount: 6 })
  assert.equal(plan.images, 6)
  assert.equal(plan.keyframe, true)
  assert.equal(plan.refsDropped, 1)
})

test('omni：有参考视频时任务固定为参考图生成', () => {
  const plan = planVideo({ ...base, hasKeyframe: true, refVideoCount: 1, requestedDuration: 12, cap: 0 })
  assert.equal(plan.task, 'reference_to_video')
  assert.equal(plan.videos, 1)
  assert.equal(plan.duration, 12)
})

test('omni：2 条以上参考视频时只能 3–10 秒', () => {
  const plan = planVideo({ ...base, refVideoCount: 2, requestedDuration: 12, cap: 0 })
  assert.equal(plan.duration, 10)
  assert.ok(plan.notes.some((n) => n.includes('3–10')))
})

test('omni：参考视频最多 3 条', () => {
  const plan = planVideo({ ...base, refVideoCount: 4 })
  assert.equal(plan.videos, 3)
})

test('omni：时长夹到 3–15 秒', () => {
  assert.equal(planVideo({ ...base, hasKeyframe: true, requestedDuration: 2 }).duration, 3)
  assert.equal(planVideo({ ...base, requestedDuration: 30, cap: 0 }).duration, 15)
})

test('通用协议：只发一张首帧，参考图与参考视频都记账不发送', () => {
  const plan = planVideo({ ...base, dialect: 'generic', hasKeyframe: true, refCount: 2, refVideoCount: 1 })
  assert.equal(plan.task, 'image_to_video')
  assert.equal(plan.images, 1)
  assert.equal(plan.videos, 0)
  assert.equal(plan.refsDropped, 2)
})

test('方言：auto 只认模型名里的 omni，手动选项优先', () => {
  assert.equal(resolveDialect('auto', 'gemini-omni-1.2-flash'), 'omni')
  assert.equal(resolveDialect('auto', 'veo-3.1'), 'generic')
  assert.equal(resolveDialect('generic', 'gemini-omni-1.2-flash'), 'generic')
  assert.equal(resolveDialect(undefined, 'gemini-omni-1.2-flash'), 'omni')
})

test('选角：最长名优先，单字名不误判', () => {
  const chars = [{ id: 'a', name: '林深' }, { id: 'b', name: '林' }, { id: 'c', name: '苏晚' }]
  assert.deepEqual(matchCast('雨夜，林深站在苏晚面前', chars).map((c) => c.id), ['a', 'c'])
  assert.deepEqual(matchCast('空镜：雨滴打在窗上', chars), [])
})

test('cast 映射：空数组是空镜，认不出来是未绑定', () => {
  const chars = [{ id: 'a', name: '林深' }, { id: 'b', name: '苏晚' }]
  assert.deepEqual(resolveCast([], chars), [])
  assert.equal(resolveCast(undefined, chars), null)
  assert.equal(resolveCast(['导演'], chars), null)
  assert.deepEqual(resolveCast([' 林深 ', '苏晚'], chars), ['a', 'b'])
  assert.deepEqual(resolveCast(['林深（男主）'], chars), ['a'])
})

test('时间线顺序：先集号再镜号', () => {
  const eps = [{ id: 'e2', idx: 2 }, { id: 'e1', idx: 1 }]
  const shots = [
    { episodeId: 'e1', idx: 2, createdAt: 1 },
    { episodeId: 'e2', idx: 1, createdAt: 2 },
    { episodeId: 'e1', idx: 1, createdAt: 3 }
  ]
  assert.deepEqual(
    orderShots(shots, eps).map((s) => `${s.episodeId}#${s.idx}`),
    ['e1#1', 'e1#2', 'e2#1']
  )
})

test('参考图说明：同一个角色的多张合并成一句话', () => {
  assert.equal(labelRefs(['本镜首帧', '林深', '林深']), '第1张是本镜首帧，第2–3张都是林深')
  assert.equal(labelRefs(['林深', '苏晚']), '第1张是林深，第2张是苏晚')
})

test('任务标签是人话', () => {
  assert.equal(taskLabel('reference_to_video'), '参考图生成')
  assert.equal(taskLabel('image_to_video'), '首帧生视频')
  assert.equal(taskLabel('text_to_video'), '纯文生')
})
