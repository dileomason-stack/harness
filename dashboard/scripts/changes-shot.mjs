// Screenshot the Changes page with the newest change open. Usage: node scripts/changes-shot.mjs <url> <folder>
import { webkit } from 'playwright'
const [url = 'http://127.0.0.1:8787', out = '.'] = process.argv.slice(2)
const browser = await webkit.launch()
const page = await browser.newPage({ viewport: { width: 1470, height: 920 }, deviceScaleFactor: 2 })
const errors = []
page.on('pageerror', (e) => errors.push(e.message))
await page.goto(url, { waitUntil: 'networkidle' })
await page.getByRole('button', { name: 'Changes', exact: true }).click()
await page.waitForTimeout(1000)
await page.getByText('Round tip() results').first().click()
await page.waitForTimeout(2000)
await page.screenshot({ path: `${out}/changes.png` })
console.log(errors.length ? `Page errors:\n${errors.join('\n')}` : 'No page errors')
await browser.close()
