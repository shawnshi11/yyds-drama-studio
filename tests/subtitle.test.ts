import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildCues, formatAss, formatSrt, subtitleText, wrapSubtitle } from '../src/shared/subtitle.ts'

test('去掉说话人前缀与括号里的动作', () => {
  assert.equal(subtitleText('苏晚：见光的不是这段，是你。'), '见光的不是这段，是你。')
  assert.equal(subtitleText('苏晚：（冷冷地）你确定？'), '你确定？')
  assert.equal(subtitleText('你确定这段不能见光？'), '你确定这段不能见光？')
  assert.equal(subtitleText('   '), '')
})

test('时间轴：空台词只推进时钟，不出字幕', () => {
  const cues = buildCues([
    { dialogue: '苏晚：见光的不是这段，是你。', duration: 4 },
    { dialogue: '', duration: 3 },
    { dialogue: '签了它，明天你就当没来过。', duration: 5 }
  ])
  assert.deepEqual(cues.map((c) => [c.startSec, c.endSec]), [[0, 4], [7, 12]])
  assert.deepEqual(cues.map((c) => c.index), [1, 2])
})

test('断行：按全角宽度算，拉丁字算半个', () => {
  assert.deepEqual(wrapSubtitle('一二三四五六七八九十一二三四五'), ['一二三四五六七八九十一二三四', '五'])
  assert.deepEqual(wrapSubtitle('abcdefghijklmnopqrstuvwxyz'), ['abcdefghijklmnopqrstuvwxyz'])
})

test('断行：不让一行只剩标点', () => {
  const lines = wrapSubtitle('你说什么？！她跟蔺行去机场了？！')
  assert.ok(lines.length > 1)
  assert.ok(!/^[？?！!。，,]+$/.test(lines[lines.length - 1]))
})

test('断行：超长截断带省略号', () => {
  const lines = wrapSubtitle('一'.repeat(60), 14, 3)
  assert.equal(lines.length, 3)
  assert.ok(lines[2].endsWith('…'))
})

test('SRT：序号、时间码、条数', () => {
  const srt = formatSrt(
    buildCues([
      { dialogue: '甲：你好。', duration: 2 },
      { dialogue: '乙：好。', duration: 3 }
    ])
  )
  assert.equal(srt.split('\n')[0], '1')
  assert.equal(srt.split('\n')[1], '00:00:00,000 --> 00:00:02,000')
  assert.equal(srt.split('\n\n').filter((b) => b.trim()).length, 2)
})

test('ASS：画布尺寸、事件行、时间格式', () => {
  const ass = formatAss(
    buildCues([
      { dialogue: '甲：你好。', duration: 2 },
      { dialogue: '乙：好。', duration: 3 }
    ])
  )
  assert.match(ass, /PlayResX: 720\nPlayResY: 1280/)
  assert.equal((ass.match(/^Dialogue: /gm) ?? []).length, 2)
  assert.match(ass, /^Dialogue: 0,0:00:00\.00,0:00:02\.00,Main/m)
})
