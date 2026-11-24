// Screenshot every top-level page. Usage: node scripts/all-shot.mjs <folder>
import { webkit } from 'playwright'
const out = process.argv[2] ?? '.'
const browser = await webkit.launch()
const page = await browser.newPage({ viewport: { width: 1470, height: 920 }, deviceScaleFactor: 1 })
await page.goto('http://127.0.0.1:8787', { waitUntil: 'networkidle' })
await page.waitForTimeout(2500)
await page.screenshot({ path: `${out}/0-monitor.png` })
const names = await page.$$eval('header button', (bs) => bs.map((b) => b.textContent?.trim()).filter(Boolean))
console.log('top buttons:', names.join(' | '))
for (const name of ['Ask', 'Brain', 'Changes', 'Queue', 'Showcase', 'Agents', 'History']) {
  const b = page.getByRole('button', { name, exact: true }).first()
  if (!(await b.count())) { console.log('no button', name); continue }
  await b.click(); await page.waitForTimeout(1500)
  await page.screenshot({ path: `${out}/${name.toLowerCase()}.png` })
  await page.goto('http://127.0.0.1:8787', { waitUntil: 'networkidle' }); await page.waitForTimeout(800)
}
await browser.close()
