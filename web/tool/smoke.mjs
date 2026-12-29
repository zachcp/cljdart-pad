// Opens the playground, runs every sample, and prints how each one ended.
// Exits non-zero if a sample does not start. Needs ~3 GB of free memory for
// Chromium while DDC compiles Flutter in the worker.
//
//   npx playwright install chromium
//   node tool/smoke.mjs [http://localhost:8790/] [screenshot-dir]
import { mkdirSync } from 'node:fs';
import { chromium } from 'playwright';

const url = process.argv[2] ?? 'http://localhost:8790/';
const shots = process.argv[3];
if (shots) mkdirSync(shots, { recursive: true });

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
await page.goto(url);
await page.waitForFunction(() => /Started|error|failed/i.test(document.getElementById('status').textContent), null, {
  timeout: 300_000,
});
const samples = await page.evaluate(() => fetch('samples.json').then((r) => r.json()));
const failed = [];
for (const s of samples) {
  const before = await page.locator('#console .line').count();
  await page.locator('#samples .title').getByText(s.title, { exact: true }).click();
  await page.waitForFunction((id) => location.hash === `#${id}`, s.id);
  await page.waitForFunction(
    () => !document.getElementById('run').disabled && !/…/.test(document.getElementById('status').textContent),
    null,
    { timeout: 120_000 },
  );
  await page.waitForTimeout(1000);
  const status = await page.locator('#status').innerText();
  const lines = await page.evaluate(
    (n) => [...document.querySelectorAll('#console .line')].slice(n).map((l) => [l.className, l.textContent]),
    before,
  );
  const errors = lines.filter(([c]) => c.includes('error')).map(([, t]) => t);
  // Which compiler turned the cljd into Dart: the browser's (Wasm) or the server.
  const where = lines.map(([, t]) => t.match(/cljd→Dart [^(]*\(([^)]*)\)/)?.[1]).findLast(Boolean) ?? '';
  if (!status.startsWith('Started')) failed.push(s.id);
  if (shots) await page.screenshot({ path: `${shots}/${s.id}.png` });
  console.log(`${s.id.padEnd(30)} ${status.padEnd(24)} ${where.padEnd(13)} ${errors.at(-1)?.replace(/\s+/g, ' ').slice(0, 160) ?? ''}`);
}
await browser.close();
if (failed.length) {
  console.log(`\n${failed.length} of ${samples.length} samples did not start: ${failed.join(', ')}`);
  process.exit(1);
}
