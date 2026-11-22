// Screenshot the Brain Monitor, then again mid-"replay" so the beams show.
// Usage: node scripts/monitor-shot.mjs <url> <folder> [width] [height]
import { webkit } from 'playwright'
const [url = 'http://127.0.0.1:8787', out = '.', w = '1470', h = '920'] = process.argv.slice(2)
const browser = await webkit.launch()
const page = await browser.newPage({ viewport: { width: +w, height: +h }, deviceScaleFactor: 2 })
const errors = []
page.on('pageerror', (e) => errors.push(e.message))
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
await page.goto(url, { waitUntil: 'networkidle' })
await page.waitForTimeout(3500)
await page.screenshot({ path: `${out}/monitor.png` })
await page.getByRole('button', { name: /REPLAY/ }).click()
await page.waitForTimeout(1300)
await page.screenshot({ path: `${out}/monitor-beams.png` })
console.log(errors.length ? `Page errors:\n${errors.join('\n')}` : 'No page errors')
await browser.close()
