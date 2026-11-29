import { chromium } from '../node_modules/playwright/index.mjs'

const browser = await chromium.launch({ headless: true, executablePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe' })
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  page.on('pageerror', error => console.log('Page error:', error.message))
  await page.addInitScript(() => localStorage.setItem('cc_token', 'ui-test'))
  await page.route('http://127.0.0.1:5173/api/**', route => route.fulfill({ status: 503, contentType: 'application/json', body: '{}' }))
  await page.goto('http://127.0.0.1:5173/', { waitUntil: 'networkidle' })
  await page.getByRole('button', { name: 'EN', exact: true }).click()
  const text = await page.locator('body').innerText()
  if (!text.includes('Make every resume target the desired job')) throw new Error('Home hero was not translated')
  if (text.includes('{{') || text.includes('current.company')) throw new Error('Template placeholder leaked into the page')
  await page.getByRole('button', { name: 'Chinese', exact: true }).click()
  const chinese = await page.locator('body').innerText()
  if (chinese.includes('{{') || chinese.includes('current.company')) throw new Error('Template placeholder leaked after switching back')
  console.log('Language switching rendered without template placeholders')
} finally {
  await browser.close()
}
