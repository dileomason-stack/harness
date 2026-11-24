import { webkit, devices } from 'playwright'
const b = await webkit.launch()
const p = await b.newPage({ ...devices['iPhone 15'] })
await p.goto('http://127.0.0.1:8787/')
await p.waitForTimeout(2500)
await p.screenshot({ path: process.argv[2] })
await b.close()
