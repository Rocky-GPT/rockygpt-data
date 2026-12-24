// Opens a few public pages like a visitor, waits, and keeps a picture and the texts of the frames. It clicks nothing and types nothing.
import { createRequire } from 'node:module';
import { readFileSync, writeFileSync } from 'node:fs';
const { chromium } = createRequire(process.cwd() + '/')('playwright-core');
const out = process.argv[2];
const browser = await chromium.launch({ channel: 'chrome' });
let n = 0;
for (const url of readFileSync('cloud1224/see.txt', 'utf8').split('\n').map((line) => line.trim()).filter(Boolean)) {
  n += 1;
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 2 });
  const asked = [];
  page.on('response', (answer) => asked.push(`${answer.status()} ${answer.request().resourceType()} ${answer.url().slice(0, 220)}`));
  const seen = { url };
  try {
    seen.status = (await page.goto(url, { waitUntil: 'load', timeout: 45_000 }))?.status();
    await page.waitForTimeout(12_000);
    seen.title = await page.title();
    seen.bot = await page.evaluate(() => {
      const all = (root) => [...root.querySelectorAll('*')].flatMap((e) => [e, ...(e.shadowRoot ? all(e.shadowRoot) : [])]);
      const box = document.querySelector('#edsights-chatbot');
      return { there: Boolean(box), html: box?.outerHTML.slice(0, 6000), words: box ? all(box).map((e) => e.innerText).filter(Boolean).slice(0, 20) : [] };
    });
    seen.frames = await Promise.all(page.frames().map(async (frame) => ({ url: frame.url().slice(0, 200), words: (await frame.evaluate(() => document.body?.innerText.slice(0, 1500)).catch(() => '')) || '' })).slice(1));
    await page.screenshot({ path: `${out}/${n}.png` });
  } catch (error) { seen.error = String(error).slice(0, 300); }
  seen.asked = asked.filter((line) => /edsights|cloudfront|chat/i.test(line));
  writeFileSync(`${out}/${n}.json`, JSON.stringify(seen, null, 1));
  await page.close();
}
await browser.close();
