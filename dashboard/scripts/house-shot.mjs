// Screenshot the house cards on desktop (Agents → House hunter) and on a phone. Usage: node scripts/house-shot.mjs <folder>
import { webkit, devices } from 'playwright'
const out = process.argv[2] ?? '.'
const b = await webkit.launch()
const errors = []
const p = await b.newPage({ viewport: { width: 1470, height: 920 } })
p.on('pageerror', (e) => errors.push(e.message))
await p.goto('http://127.0.0.1:8787/#houses', { waitUntil: 'networkidle' }); await p.waitForTimeout(2500)
await p.screenshot({ path: `${out}/houses-desktop.png` })
await p.getByRole('button', { name: 'Home', exact: true }).click(); await p.waitForTimeout(1500)
await p.screenshot({ path: `${out}/home.png` })
const ctx = await b.newContext({ ...devices['iPhone 15'] })
const m = await ctx.newPage()
m.on('pageerror', (e) => errors.push(e.message))
await m.goto('http://127.0.0.1:8787/#houses', { waitUntil: 'networkidle' }); await m.waitForTimeout(2500)
await m.screenshot({ path: `${out}/houses-phone.png` })
console.log(errors.length ? errors.join('\n') : 'no page errors')
await b.close()
