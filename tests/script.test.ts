import { test } from 'node:test'
import assert from 'node:assert/strict'
import { coverage, covers, normalizeLine, parseScriptLines } from '../src/shared/script.ts'

const script = `【场景】乔家门外走廊 · 日 · 阴雨
蔺行：（收起黑伞，递过机票）小艺，行李我都帮你办妥了。
乔艺：（握紧手机）反悔什么？
（她把伞靠在门边，没有接机票）

【场景】白氏大厦大堂 · 日 · 大雨
白熠：（抓着助理衣领）你说什么？！`

test('解析剧本：场景头与台词行', () => {
  const lines = parseScriptLines(script)
  assert.equal(new Set(lines.map((l) => l.scene)).size, 2)
  assert.deepEqual(
    lines.filter((l) => l.needsCoverage).map((l) => l.text),
    ['小艺，行李我都帮你办妥了。', '反悔什么？', '你说什么？！']
  )
})

test('解析剧本：场景/动作行不产生台词', () => {
  const lines = parseScriptLines(script)
  assert.ok(!lines.some((l) => l.text.includes('她把伞靠在门边')))
  assert.ok(!lines.some((l) => l.speaker.startsWith('【场景】')))
})

test('标点与空白不参与比较', () => {
  assert.equal(normalizeLine('小艺，行李我都帮你办妥了。'), '小艺行李我都帮你办妥了')
  const line = parseScriptLines(script)[0]
  assert.equal(covers('……小艺  行李我都帮你办妥了', line), true)
})

test('覆盖率：漏句会被报出来', () => {
  const lines = parseScriptLines(script)
  const cov = coverage([{ dialogue: '小艺，行李我都帮你办妥了。' }], lines)
  assert.equal(cov.total, 3)
  assert.equal(cov.covered, 1)
  assert.deepEqual(
    cov.missing.map((l) => l.text),
    ['反悔什么？', '你说什么？！']
  )
})

test('覆盖率：全部命中', () => {
  const lines = parseScriptLines(script)
  const cov = coverage(
    [{ dialogue: '小艺，行李我都帮你办妥了。' }, { dialogue: '反悔什么？' }, { dialogue: '你说什么？！' }],
    lines
  )
  assert.equal(cov.missing.length, 0)
  assert.equal(cov.covered, cov.total)
})
