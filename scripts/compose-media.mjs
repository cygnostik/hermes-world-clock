// Serve only the required media assets inside Playwright. No listening socket.
import { chromium } from 'playwright';
import { fileURLToPath } from 'node:url';

const origin = 'https://world-clock.invalid';
const assets = new Map([
  '/promo.html',
  '/land-110m.geojson',
  '/fonts/vt323-VT323-Regular.ttf',
  '/fonts/DepartureMono-Regular.woff2',
  '/shots/menu.png',
].map(name => [origin + name, fileURLToPath(new URL('../media' + name, import.meta.url))]));
const jobs = [
  ['catalog-banner.png', 1200, 600, 'catalog'],
  ['social-preview.png', 1280, 640, 'catalog'],
  ['readme-hero.png', 1600, 800, 'hero'],
];
const browser = await chromium.launch();
try {
  for (const [name, width, height, mode] of jobs) {
    const page = await browser.newPage({ viewport: { width, height } });
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.route('**/*', route => {
      const path = assets.get(route.request().url().split('?')[0]);
      return path ? route.fulfill({ path }) : route.abort();
    });
    await page.goto(`${origin}/promo.html?w=${width}&h=${height}&mode=${mode}`);
    await page.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
    await page.evaluate(() => document.fonts.ready);
    if (errors.length) throw new Error(errors.join('\n'));
    const fit = await page.evaluate(() => window.__fit);
    await page.screenshot({ path: fileURLToPath(new URL('../docs/media/' + name, import.meta.url)) });
    console.log(name, JSON.stringify(fit));
    await page.close();
  }
} finally {
  await browser.close();
}
