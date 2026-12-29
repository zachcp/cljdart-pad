// Opens the playground, runs every sample, and prints how each one ended.
// Exits non-zero if a sample does not start or a scene fails to render.
// CLJDPAD_SCENES_ONLY=1 checks only the scene examples, including on Pages.
// Needs ~3 GB of free memory for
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
const allSamples = await page.evaluate(() => fetch('samples.json').then((r) => r.json()));
const samples = process.env.CLJDPAD_SCENES_ONLY === '1'
  ? allSamples.filter((s) => s.id.startsWith('scene_'))
  : allSamples;
if (!samples.length) throw new Error('No matching samples were found');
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
  const scene = s.id.startsWith('scene_');
  let renderError;
  if (scene && (await page.locator('#status').innerText()).startsWith('Started')) {
    try {
      // "Started" only means main() ran. Resource failures can leave a
      // Flutter error widget, or an empty canvas, after compilation succeeds.
      await page.waitForFunction((n) => {
        const lines = [...document.querySelectorAll('#console .line')].slice(n);
        return lines.some((l) => l.textContent.includes('flutter_scene: depth is'));
      }, before, { timeout: 180_000 });
      if (s.id === 'scene_dash') {
        await page.waitForFunction((n) => {
          const lines = [...document.querySelectorAll('#console .line')].slice(n);
          return lines.some((l) => l.textContent.includes('Dash: model loaded in'));
        }, before, { timeout: 180_000 });
      }
    } catch {
      renderError = 'Scene did not finish loading and render a frame';
    }
  }
  await page.waitForTimeout(1000);
  const status = await page.locator('#status').innerText();
  const lines = await page.evaluate(
    (n) => [...document.querySelectorAll('#console .line')].slice(n).map((l) => [l.className, l.textContent]),
    before,
  );
  const errors = lines.filter(([c, t]) => c.includes('error') ||
    (scene && /Dash: load failed|Failed to initialize|zero draw calls|scene resources failed/i.test(t)))
    .map(([, t]) => t);
  if (renderError) errors.push(renderError);
  // Which compiler turned the cljd into Dart: the browser's (Wasm) or the server.
  const where = lines.map(([, t]) => t.match(/cljd→Dart [^(]*\(([^)]*)\)/)?.[1]).findLast(Boolean) ?? '';
  if (!status.startsWith('Started') || (scene && errors.length)) failed.push(s.id);
  if (shots) await page.screenshot({ path: `${shots}/${s.id}.png` });
  console.log(`${s.id.padEnd(30)} ${status.padEnd(24)} ${where.padEnd(13)} ${errors.at(-1)?.replace(/\s+/g, ' ').slice(0, 160) ?? ''}`);
}
await browser.close();
if (failed.length) {
  console.log(`\n${failed.length} of ${samples.length} samples failed: ${failed.join(', ')}`);
  process.exit(1);
}
