// Screenshot Home, Agents (several agents) and the map. Usage: node scripts/new-shot.mjs <folder>
import { webkit } from 'playwright'
const out = process.argv[2] ?? '.'
const b = await webkit.launch()
const p = await b.newPage({ viewport: { width: 1470, height: 920 } })
const errors = []
p.on('pageerror', (e) => errors.push(e.message))
await p.goto('http://127.0.0.1:8787', { waitUntil: 'networkidle' }); await p.waitForTimeout(2000)
await p.screenshot({ path: `${out}/home.png` })
await p.getByRole('button', { name: 'Agents', exact: true }).click(); await p.waitForTimeout(1500)
for (const name of ['Daily review', 'Bug hunter', 'Application helper', 'Showcase', 'Code changer', 'Later queue', 'Every run']) {
  await p.getByRole('button', { name: new RegExp('^' + name) }).first().click(); await p.waitForTimeout(1500)
  await p.screenshot({ path: `${out}/agent-${name.replace(/ /g, '-').toLowerCase()}.png` })
}
console.log(errors.length ? errors.join('\n') : 'no page errors')
await b.close()
