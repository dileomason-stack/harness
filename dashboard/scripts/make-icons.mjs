// Render public/icon.svg into the PNG sizes the Mac uses for the Dock app: node scripts/make-icons.mjs
import { webkit } from 'playwright'
import { readFileSync } from 'fs'
const svg = readFileSync('public/icon.svg', 'utf8')
const browser = await webkit.launch()
for (const size of [180, 512]) {
  const page = await browser.newPage({ viewport: { width: size, height: size } })
  await page.setContent(`<html><body style="margin:0">${svg.replace('<svg ', `<svg width="${size}" height="${size}" `)}</body></html>`)
  await page.screenshot({ path: `public/icon-${size}.png` })
}
await browser.close()
