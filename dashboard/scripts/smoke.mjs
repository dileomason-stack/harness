// Click-through check of the dashboard: launch an agent, watch it, open its details.
// Usage: node scripts/smoke.mjs <url> <screenshot-folder>
import { webkit } from 'playwright'

const [url = 'http://127.0.0.1:8787', out = '.'] = process.argv.slice(2)
const browser = await webkit.launch()
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } })
const errors = []
page.on('pageerror', (e) => errors.push(e.message))
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()))

await page.goto(url, { waitUntil: 'networkidle' })
await page.waitForTimeout(500)
await page.getByRole('combobox').first().selectOption('lucky-stem')
await page.getByPlaceholder(/What should the agent do/).fill('List the 3 main files in this project and what each one does. One line each.')
await page.getByRole('button', { name: /Launch/ }).click()
await page.waitForTimeout(4000)
await page.screenshot({ path: `${out}/live.png` })
await page.getByText('Finished').first().waitFor({ timeout: 90_000 }).catch(() => {})
await page.waitForTimeout(1500)
await page.getByRole('button', { name: 'Open' }).first().click()
await page.waitForTimeout(1500)
await page.screenshot({ path: `${out}/drawer.png` })
console.log(errors.length ? `Page errors:\n${errors.join('\n')}` : 'No page errors')
await browser.close()
