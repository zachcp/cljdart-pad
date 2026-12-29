// Builds the static site into build/: the editor bundle, the DartPad bridge,
// and samples.json generated from examples/ and the ClojureDart repository's
// samples.
// The DartPad SDK in build/dartpad_sdk is produced separately (see README).
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as esbuild from 'esbuild';

const root = new URL('..', import.meta.url).pathname;
const out = join(root, 'build');
const cljd = join(root, '../compiler/.cljd');
mkdirSync(out, { recursive: true });

// Samples that need native plugins, FFI, isolates, or test runners, none of
// which run in a browser sandbox. first_flutter_app_codelabs needs
// english_words, whose archive the in-browser pub client fails to extract
// ("Unexpected end of tar file") with dartpad 0.1.4.
const unsupported = new Set([
  'ffi', 'fficjson', 'isolates', 'platform_view', 'shared_preferences',
  'syncfusion_flutter_charts', 'video_player', 'webview', 'widget_tests',
  'first_flutter_app_codelabs',
]);

function readmeTopics() {
  const topics = {};
  let current;
  for (const line of readFileSync(join(cljd, 'samples/README.md'), 'utf8').split('\n')) {
    const heading = line.match(/^### \[(.+)\]\(\.\/(.+)\)/);
    if (heading) {
      current = topics[heading[2]] = { title: heading[1], concepts: [], widgets: [] };
    } else if (current && /^- /.test(line) && !line.includes('Particular widgets')) {
      current.concepts.push(line.slice(2).trim());
    } else if (current && /^\s+- /.test(line)) {
      current.widgets.push(line.trim().slice(2));
    } else if (/^##? /.test(line)) {
      current = undefined;
    }
  }
  return topics;
}

// Each directory holds one sample: upstream's under samples/, and the
// playground's own under examples/ (listed first).
function samples(dir, topics) {
  return readdirSync(dir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && !unsupported.has(d.name))
    .map(({ name }) => {
      const src = execFileSync('find', [join(dir, name, 'src'), '-name', '*.cljd'], { encoding: 'utf8' })
        .trim().split('\n')[0];
      const source = readFileSync(src, 'utf8');
      const doc = source.match(/^\(ns\s+[^\s]+\s+"((?:[^"\\]|\\.)*)"/m)?.[1];
      const t = topics[name] ?? {};
      return {
        id: name,
        title: t.title ?? name.replace(/[_-]/g, ' ').replace(/^./, (c) => c.toUpperCase()),
        description: doc?.split('\n')[0] ?? '',
        concepts: t.concepts ?? [],
        widgets: t.widgets ?? [],
        source,
      };
    })
    .sort((a, b) => (a.id === 'counter' ? -1 : b.id === 'counter' ? 1 : a.title.localeCompare(b.title)));
}

// Upstream samples first, then the playground's own examples, scenes last.
const upstream = samples(join(cljd, 'samples'), readmeTopics());
const own = samples(join(root, 'examples'), {});
const scenes = own.filter((s) => /scene/.test(s.id));
const rest = own.filter((s) => !/scene/.test(s.id));
writeFileSync(join(out, 'samples.json'), JSON.stringify([...upstream, ...rest, ...scenes]));
copyFileSync(join(cljd, 'logo.svg'), join(out, 'logo.svg'));
for (const f of ['index.html', 'style.css', 'cljd_worker.js', 'sw.js']) copyFileSync(join(root, 'src', f), join(out, f));

await esbuild.build({
  entryPoints: [join(root, 'src/app.js')],
  bundle: true,
  format: 'esm',
  minify: true,
  outfile: join(out, 'app.js'),
});

execFileSync('dart', ['compile', 'js', '-O2', '--no-source-maps', 'src/bridge.dart', '-o', join(out, 'bridge.js')], {
  cwd: root,
  stdio: 'inherit',
});
