import fs from 'node:fs'
import path from 'node:path'
import type { BrowserWindow } from 'electron'

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** dev-only: click through the app and save a PNG per page (used for visual verification) */
export async function captureTour(win: BrowserWindow, dir: string): Promise<void> {
  fs.mkdirSync(dir, { recursive: true })
  const clickText = (selector: string, text: string) => `
    (() => {
      const el = [...document.querySelectorAll(${JSON.stringify(selector)})]
        .find((n) => (n.textContent || '').includes(${JSON.stringify(text)}));
      if (el) { el.click(); return true } return false
    })()`

  const dbg = win.webContents.debugger
  if (!dbg.isAttached()) dbg.attach('1.3')

  const shot = async (name: string, wait = 700) => {
    await sleep(wait)
    // force a fresh composited frame, otherwise capturePage can hand back the previous one
    await win.webContents.executeJavaScript(
      'new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(1))))'
    )
    const res = (await dbg.sendCommand('Page.captureScreenshot', {
      format: 'png',
      fromSurface: true,
      captureBeyondViewport: false
    })) as { data: string }
    fs.writeFileSync(path.join(dir, name), Buffer.from(res.data, 'base64'))
  }

  await shot('01-projects.png', 1200)

  await win.webContents.executeJavaScript(clickText('.hint .btn', '新建项目'))
  await shot('01b-new-project.png', 600)
  await win.webContents.executeJavaScript(clickText('.editor .btn', '取消'))
  await sleep(400)

  const wanted = process.env.STUDIO_SHOT_TITLE ?? ''
  await win.webContents.executeJavaScript(
    wanted
      ? clickText('.row.clickable', wanted)
      : "(() => { const el = document.querySelector('.row.clickable'); if (el) { el.click(); return true } return false })()"
  )
  await shot('02-script.png', 1400)

  await win.webContents.executeJavaScript(clickText('.tabs button', '角色'))
  await shot('03-cast.png')

  await win.webContents.executeJavaScript(
    "(() => { const el = document.querySelector('.list .row.clickable'); if (el) { el.click(); return true } return false })()"
  )
  await shot('03b-cast-upload.png', 900)
  await win.webContents.executeJavaScript(
    "(() => { const el = document.querySelector('.list .row.clickable'); if (el) { el.click(); return true } return false })()"
  )
  await sleep(300)

  await win.webContents.executeJavaScript(clickText('.tabs button', '分镜'))
  await shot('04-board.png')

  await win.webContents.executeJavaScript(clickText('.tabs button', '时间线'))
  await shot('05-timeline.png', 1600)

  await win.webContents.executeJavaScript(clickText('.seg button', '任务'))
  await shot('06-jobs.png')

  await win.webContents.executeJavaScript(clickText('.icon-btn[title="设置"]', ''))
  await shot('07-settings.png')
}
