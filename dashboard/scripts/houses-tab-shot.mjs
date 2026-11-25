// Screenshot the Houses tab on the Mac and on a phone. Usage: node scripts/houses-tab-shot.mjs <folder>
import { webkit, devices } from 'playwright'
const out = process.argv[2] ?? '.'
const b = await webkit.launch()
const errors = []
const p = await b.newPage({ viewport: { width: 1470, height: 920 } })
p.on('pageerror', (e) => errors.push(e.message))
await p.goto('http://127.0.0.1:8787', { waitUntil: 'networkidle' }); await p.waitForTimeout(1500)
await p.getByRole('button', { name: 'Houses', exact: true }).click(); await p.waitForTimeout(2000)
await p.screenshot({ path: `${out}/houses-tab.png` })
const ctx = await b.newContext({ ...devices['iPhone 15'] })
const m = await ctx.newPage()
m.on('pageerror', (e) => errors.push(e.message))
await m.goto('http://127.0.0.1:8787', { waitUntil: 'networkidle' }); await m.waitForTimeout(1500)
await m.getByRole('button', { name: 'Houses', exact: true }).click(); await m.waitForTimeout(2000)
await m.screenshot({ path: `${out}/houses-phone-tab.png` })
console.log(errors.length ? errors.join('\n') : 'no page errors')
await b.close()
