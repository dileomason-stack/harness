// Screenshot the Code tab (terminal tabs) and the House hunter card. Usage: node scripts/code-shot.mjs <folder>
import { webkit } from 'playwright'
const out = process.argv[2] ?? '.'
const b = await webkit.launch()
const p = await b.newPage({ viewport: { width: 1470, height: 920 } })
const errors = []
p.on('pageerror', (e) => errors.push(e.message))
await p.goto('http://127.0.0.1:8787', { waitUntil: 'networkidle' }); await p.waitForTimeout(1500)
await p.getByRole('button', { name: 'Code', exact: true }).click(); await p.waitForTimeout(3000)
await p.screenshot({ path: `${out}/code.png` })
await p.getByRole('button', { name: 'New chat' }).click(); await p.waitForTimeout(1500)
await p.screenshot({ path: `${out}/code-new.png` })
await p.getByRole('button', { name: 'Agents', exact: true }).click(); await p.waitForTimeout(1500)
await p.getByRole('button', { name: /^House hunter/ }).first().click(); await p.waitForTimeout(1500)
await p.screenshot({ path: `${out}/house.png` })
console.log(errors.length ? errors.join('\n') : 'no page errors')
await b.close()
