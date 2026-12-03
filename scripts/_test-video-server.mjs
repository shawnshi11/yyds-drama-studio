// 测试用假视频服务：OpenAI 风格（create → poll completed → /content）、
// 永不响应的任务（用来验中止）、以及记录 DELETE 取消通知。
import http from 'node:http'
import fs from 'node:fs'

const [, , mp4, port = '8788'] = process.argv
const EDITS = process.env.EDITS ?? '404' // 'ok' | '404'
const PNG = fs.readFileSync(process.env.PNG || '/tmp/ref-test.png').toString('base64')
const log = (...a) => console.log('[server]', ...a)

http
  .createServer((req, res) => {
    if (req.url === '/v1/videos/vid_quick') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ id: 'vid_quick', status: 'completed' }))
      return
    }
    if (req.url === '/v1/videos/vid_quick/content') {
      const buf = fs.readFileSync(mp4)
      res.writeHead(200, { 'content-type': 'video/mp4', 'content-length': buf.length })
      res.end(buf)
      return
    }
    if (req.method === 'POST' && (req.url === '/v1/videos' || req.url === '/v1/slowvideos')) {
      let size = 0
      const chunks = []
      req.on('data', (c) => {
        size += c.length
        chunks.push(c)
      })
      req.on('end', () => {
        try {
          const body = JSON.parse(Buffer.concat(chunks).toString())
          log(
            'body keys:',
            Object.keys(body).join(','),
            '| image:',
            body.image ? body.image.length + ' chars' : 'none',
            '| references:',
            body.references ? body.references.length + ' 张' : 'none',
            '| names:',
            JSON.stringify(body.reference_names ?? null)
          )
          log('prompt:', String(body.prompt).slice(0, 220))
        } catch {
          log('body not json', size, 'bytes')
        }
        if (req.url === '/v1/slowvideos') {
          res.writeHead(200, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ id: 'vid_slow', status: 'queued' }))
          return
        }
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ id: 'vid_quick', status: 'queued' }))
      })
      return
    }
    if (req.method === 'POST' && req.url === '/v1/slowvideos-legacy') {
      log('POST /v1/slowvideos → job that never finishes')
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ id: 'vid_slow', status: 'queued' }))
      return
    }
    if (req.method === 'DELETE') {
      log('DELETE', req.url, '← 取消通知收到了')
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end('{"ok":true}')
      return
    }
    if (req.url === '/v1/slowvideos/vid_slow') {
      log('GET poll (holding the connection open)')
      return // never answers
    }
    if (req.method === 'POST' && req.url?.endsWith('/chat/completions')) {
      let size = 0
      const chunks = []
      req.on('data', (c) => {
        size += c.length
        chunks.push(c)
      })
      req.on('end', () => {
        const body = JSON.parse(Buffer.concat(chunks).toString())
        const user = body.messages?.find((m) => m.role === 'user')?.content ?? ''
        log('CHAT prompt:', String(user).slice(-420))
        const prompt = String(user)
        let out
        if (prompt.includes('漏掉了下面这些剧本台词')) {
          // 补镜：把点名的台词原样各出一镜
          const listed = prompt
            .split('漏掉的台词')[1]
            .split('\n')
            .filter((l) => /^\d+\./.test(l.trim()))
            .map((l) => l.replace(/^\s*\d+\.\s*/, '').trim())
          out = {
            shots: listed.map((l) => ({
              scene: '补镜画面：' + l.slice(0, 20),
              camera: '中景 · 固定',
              dialogue: l.split('：').slice(1).join('：') || l,
              duration: 5
            }))
          }
          log('REPAIR 收到', listed.length, '句')
        } else if (prompt.includes('拆成分镜')) {
          // 第一版故意只覆盖两句：用来验证覆盖率检查与补镜
          out = {
            shots: [
              { scene: '假分镜一', camera: '中景', dialogue: '小艺，车在楼下了，手续都办妥了。', duration: 5 },
              { scene: '假分镜二', camera: '近景', dialogue: '走吧，再也不回来了。', duration: 5 }
            ]
          }
          log('STORYBOARD 返回 2 镜（故意漏台词）')
        } else {
          out = {
            title: '本地假剧本',
            summary: '这是假服务的返回',
            characters: [],
            script: '【场景】测试 · 现在\nGPT：这是一句台词。'
          }
        }
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(out) } }] }))
      })
      return
    }
    if (req.method === 'POST' && req.url?.endsWith('/images/edits')) {
      log('POST', req.url, '← 参考生图请求', EDITS)
      if (EDITS === '404') {
        res.writeHead(404, { 'content-type': 'application/json' })
        res.end('{"error":{"message":"images.edits is not supported"}}')
        return
      }
      let size = 0
      req.on('data', (c) => (size += c.length))
      req.on('end', () => {
        log('  参考生图请求体', size, '字节')
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ data: [{ b64_json: PNG }] }))
      })
      return
    }
    if (req.method === 'POST' && req.url?.endsWith('/images/generations')) {
      log('POST', req.url, '← 纯文字生图请求')
      req.on('data', () => undefined)
      req.on('end', () => {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ data: [{ b64_json: PNG }] }))
      })
      return
    }
    res.writeHead(404, { 'content-type': 'application/json' })
    res.end('{"error":"not found"}')
  })
  .listen(Number(port), '127.0.0.1', () => log('listening on', port))
