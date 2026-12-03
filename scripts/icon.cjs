// Renders build/icon.png (1024) from an inline SVG, using Electron's own rasteriser.
const { app, BrowserWindow } = require('electron')
const fs = require('node:fs')
const path = require('node:path')

const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024">
  <defs>
    <linearGradient id="g" x1="0.1" y1="0" x2="0.9" y2="1">
      <stop offset="0" stop-color="#6f66f4"/><stop offset="0.55" stop-color="#4f46e5"/><stop offset="1" stop-color="#3a2fc4"/>
    </linearGradient>
    <linearGradient id="sheen" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#fff" stop-opacity="0.2"/><stop offset="0.55" stop-color="#fff" stop-opacity="0"/>
    </linearGradient>
  </defs>
  <rect x="32" y="32" width="960" height="960" rx="212" fill="url(#g)"/>
  <rect x="32" y="32" width="960" height="960" rx="212" fill="url(#sheen)"/>
  <g transform="translate(512 512)">
    <rect x="-186" y="-268" width="372" height="536" rx="54" fill="none" stroke="#fff" stroke-width="26" stroke-opacity="0.95"/>
    <path d="M-52 -104 L104 0 L-52 104 Z" fill="#fff" stroke="#fff" stroke-width="22" stroke-linejoin="round"/>
    <path d="M-228 -196 h42 M-228 -108 h42 M-228 -20 h42 M-228 68 h42 M-228 156 h42" stroke="#fff" stroke-opacity="0.55" stroke-width="14" stroke-linecap="round"/>
    <path d="M186 -196 h42 M186 -108 h42 M186 -20 h42 M186 68 h42 M186 156 h42" stroke="#fff" stroke-opacity="0.55" stroke-width="14" stroke-linecap="round"/>
  </g>
</svg>`

app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: 1024, height: 1024, show: false, frame: false, transparent: true, backgroundColor: '#00000000' })
  await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(
    `<html><body style="margin:0;background:transparent">${svg.replace('width="1024" height="1024"', 'width="1024" height="1024" style="display:block"')}</body></html>`
  ))
  await new Promise((r) => setTimeout(r, 250))
  const img = await win.webContents.capturePage({ x: 0, y: 0, width: 1024, height: 1024 })
  fs.mkdirSync(path.join(__dirname, '..', 'build'), { recursive: true })
  fs.writeFileSync(path.join(__dirname, '..', 'build', 'icon.png'), img.toPNG())
  app.quit()
})
