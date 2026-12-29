// Playground UI: a ClojureDart editor, sample list, preview, and console.
// cljd → Dart runs in the browser, in a Web Worker holding the self-hosted
// cljd compiler (cljd_worker.js), and falls back to the compile service
// (POST /compile) for code that compiler cannot handle. Dart → JS and running
// happen in the browser through the DartPad SDK (bridge.dart).
import { EditorView, keymap, lineNumbers, highlightActiveLine, highlightActiveLineGutter, drawSelection, Decoration } from '@codemirror/view';
import { EditorState, StateEffect, StateField } from '@codemirror/state';
import { history, historyKeymap, defaultKeymap } from '@codemirror/commands';
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { tags as t } from '@lezer/highlight';
import { default_extensions, complete_keymap } from '@nextjournal/clojure-mode';
import { prepareServiceWorker } from './service_worker.js';

const $ = (id) => document.getElementById(id);
const ui = {
  run: $('run'), restart: $('restart'), status: $('status'), samples: $('samples'), filter: $('filter'),
  filename: $('filename'), description: $('description'), concepts: $('concepts'), preview: $('preview'),
  placeholder: $('placeholder'), placeholderText: $('placeholder-text'), console: $('console'),
  consoleCount: $('console-count'), dart: $('dart'), deviceTitle: $('device-title'),
};

// --- Editor -----------------------------------------------------------------

const highlight = HighlightStyle.define([
  { tag: t.keyword, color: '#c792ea' },
  { tag: [t.definitionKeyword, t.special(t.variableName)], color: '#c792ea' },
  { tag: t.atom, color: '#7fdbca' },
  { tag: t.bool, color: '#ff9e64' },
  { tag: t.null, color: '#ff9e64' },
  { tag: t.number, color: '#ff9e64' },
  { tag: t.string, color: '#a5d97a' },
  { tag: t.regexp, color: '#a5d97a' },
  { tag: t.comment, color: '#56627d', fontStyle: 'italic' },
  { tag: t.lineComment, color: '#56627d', fontStyle: 'italic' },
  { tag: t.meta, color: '#56627d' },
  { tag: t.variableName, color: '#dbe3f4' },
  { tag: t.function(t.variableName), color: '#82aaff' },
  { tag: t.brace, color: '#6b7896' },
  { tag: t.bracket, color: '#6b7896' },
  { tag: t.punctuation, color: '#6b7896' },
]);

const setErrorLine = StateEffect.define();
const errorLine = StateField.define({
  create: () => Decoration.none,
  update(deco, tr) {
    deco = deco.map(tr.changes);
    for (const e of tr.effects) {
      if (!e.is(setErrorLine)) continue;
      deco = Decoration.none;
      if (e.value != null && e.value <= tr.state.doc.lines) {
        const line = tr.state.doc.line(e.value);
        deco = Decoration.set([Decoration.line({ class: 'cm-error-line' }).range(line.from)]);
      }
    }
    return deco;
  },
  provide: (f) => EditorView.decorations.from(f),
});

const editor = new EditorView({
  parent: $('editor'),
  state: EditorState.create({
    doc: '',
    extensions: [
      keymap.of([
        { key: 'Mod-Enter', run: () => (run(false), true) },
        { key: 'Shift-Mod-Enter', run: () => (run(true), true) },
      ]),
      lineNumbers(), highlightActiveLine(), highlightActiveLineGutter(), drawSelection(), history(),
      keymap.of([...complete_keymap, ...historyKeymap, ...defaultKeymap]),
      ...default_extensions,
      syntaxHighlighting(highlight),
      errorLine,
      EditorView.theme({}, { dark: true }),
    ],
  }),
});

// --- Console ------------------------------------------------------------------

let consoleLines = 0;
function log(level, message) {
  const row = document.createElement('div');
  row.className = `line ${level}`;
  const time = document.createElement('span');
  time.className = 't';
  time.textContent = new Date().toLocaleTimeString([], { hour12: false });
  row.append(time, message);
  ui.console.append(row);
  ui.console.scrollTop = ui.console.scrollHeight;
  ui.consoleCount.textContent = String(++consoleLines);
}

for (const tab of document.querySelectorAll('.tab')) {
  tab.addEventListener('click', () => {
    for (const el of document.querySelectorAll('[data-tab]')) {
      el.classList.toggle('active', el.dataset.tab === tab.dataset.tab);
    }
  });
}

// --- Pipeline indicator -------------------------------------------------------

function step(name, state) {
  const el = document.querySelector(`.step[data-step="${name}"]`);
  el.classList.remove('busy', 'done', 'fail');
  if (state) el.classList.add(state);
}
const status = (text) => (ui.status.textContent = text);
const ms = (t0) => `${Math.round(performance.now() - t0)} ms`;
const secs = (t0) => `${((performance.now() - t0) / 1000).toFixed(1)} s`;

// --- Samples ------------------------------------------------------------------

let samples = [];
let current;

function renderSamples() {
  const q = ui.filter.value.trim().toLowerCase();
  ui.samples.replaceChildren(
    ...samples
      .filter((s) => !q || [s.title, s.description, ...s.widgets, ...s.concepts].join(' ').toLowerCase().includes(q))
      .map((s) => {
        const li = document.createElement('li');
        const b = document.createElement('button');
        b.setAttribute('aria-current', String(s === current));
        b.innerHTML = '<span class="title"></span><span class="sub"></span>';
        b.querySelector('.title').textContent = s.title;
        b.querySelector('.sub').textContent = s.widgets.slice(0, 4).join(' · ') || s.description || s.id;
        b.addEventListener('click', () => {
          select(s);
          run('fresh');
        });
        li.append(b);
        return li;
      }),
  );
}

function select(sample) {
  current = sample;
  location.hash = sample.id;
  editor.dispatch({
    changes: { from: 0, to: editor.state.doc.length, insert: sample.source },
    effects: setErrorLine.of(null),
    selection: { anchor: 0 },
    scrollIntoView: true,
  });
  ui.filename.textContent = `${sample.id}.cljd`;
  ui.description.textContent = sample.description;
  ui.concepts.replaceChildren(
    ...sample.concepts.map((c) => Object.assign(document.createElement('span'), { className: 'chip', textContent: c })),
    ...sample.widgets.map((w) => Object.assign(document.createElement('span'), { className: 'chip widget', textContent: w })),
  );
  renderSamples();
}

ui.filter.addEventListener('input', renderSamples);

// --- Boot ---------------------------------------------------------------------

const bridge = new Promise((resolve) => {
  if (globalThis.cljdpadRuntime) resolve(globalThis.cljdpadRuntime);
  else addEventListener('cljdpad-runtime', () => resolve(globalThis.cljdpadRuntime), { once: true });
});

// sw.js lets static hosts serve the SDK's large files gzipped. Everything that
// fetches them (the DartPad worker, the app iframe) starts after it controls
// this page; on the first visit that takes one round of install and claim.
const serviceWorker = (async () => {
  try {
    await prepareServiceWorker();
  } catch (e) {
    log('warn', `No service worker (${e.message ?? e}); large SDK files load uncompressed on static hosts.`);
  }
})();

const booted = (async () => {
  const t0 = performance.now();
  await serviceWorker;
  const [runtime, { files }] = await Promise.all([bridge, fetch('runtime.json').then((r) => r.json())]);
  status('Booting Dart SDK…');
  log('info', 'Starting the DartPad worker (dart2wasm) and resolving packages from pub.dev…');
  await runtime.boot(new URL('dartpad_sdk/', location.href).href, files);
  log('ok', `Dart toolchain ready in the browser after ${secs(t0)}.`);
  return runtime;
})();
booted.catch((e) => {
  ui.placeholder.classList.add('error');
  ui.placeholderText.textContent = `Could not start the Dart toolchain: ${e.message ?? e}`;
  log('error', `Boot failed: ${e.message ?? e}`);
  status('Boot failed');
});

// --- cljd → Dart ----------------------------------------------------------------

// The self-hosted compiler only knows the Dart APIs recorded from the samples
// and examples, and only the precompiled cljd runtime namespaces, so anything
// it rejects is retried on the server, whose answer (or error) wins. A static
// site has no server, so there the in-browser compiler's error is final.
const wasmCompiler = (() => {
  const pending = new Map();
  let nextId = 0;
  let worker;
  const ready = serviceWorker.then(() => new Promise((resolve) => {
    worker = new Worker('cljd_worker.js', { type: 'module' });
    worker.addEventListener('message', ({ data }) => {
      if (data.type === 'ready') {
        log('ok', `ClojureDart compiler (WebAssembly) ready in a Web Worker after ${(data.ms / 1000).toFixed(1)} s.`);
        resolve(true);
      } else if (data.type === 'failed') {
        log('warn', `The in-browser ClojureDart compiler failed to load, using the server: ${data.error}`);
        resolve(false);
      } else {
        pending.get(data.id)?.(data);
        pending.delete(data.id);
      }
    });
    worker.addEventListener('error', (e) => {
      log('warn', `The in-browser ClojureDart compiler failed to load, using the server: ${e.message}`);
      resolve(false);
    });
  }));
  return {
    ready,
    compile: (source) => new Promise((resolve) => {
      const id = nextId++;
      pending.set(id, resolve);
      worker.postMessage({ id, source });
    }),
  };
})();

// Returns undefined when there is no compile service (a static site).
async function compileOnServer(source) {
  try {
    const response = await fetch('compile', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ source }),
    });
    if (response.headers.get('content-type')?.startsWith('application/json')) {
      return { ...(await response.json()), where: 'server' };
    }
  } catch {}
}

// Returns {ns, lib, files, where, ms?} or {error, where}. ms is the in-browser
// compile time alone, without waiting for the compiler to load.
async function compileCljd(source) {
  if (await wasmCompiler.ready) {
    const r = await wasmCompiler.compile(source);
    if (!r.error) return { ns: r.ns, lib: r.lib, files: { [`lib/${r.lib}`]: r.dart }, where: 'browser Wasm', ms: r.ms };
    const server = await compileOnServer(source);
    if (!server) return { error: r.error, where: 'browser Wasm' };
    if (!server.error) log('info', `The in-browser compiler could not compile this, so the server did: ${r.error.split('\n').pop()}`);
    return server;
  }
  return (await compileOnServer(source)) ?? { error: 'The ClojureDart compiler failed to load.', where: 'browser' };
}

// --- Hot reload or restart -------------------------------------------------------

// Dart hot reload swaps in new code but never re-runs main or recomputes a
// value that already exists, such as a top-level (def home (f/widget ...))
// that main captured. So when a top-level def value changes, Run hot restarts
// instead. Other edits, including widgets inside main's f/run (cljd compiles
// them to widget classes), hot reload and keep state.

// Top-level (def ...) forms of cljd source as [name, text], with whitespace
// collapsed.
function restartForms(source) {
  const forms = new Map();
  let depth = 0, start = -1;
  for (let i = 0; i < source.length; i++) {
    const c = source[i];
    if (c === ';') { while (i < source.length && source[i] !== '\n') i++; }
    else if (c === '\\') i++; // character literal, such as \(
    else if (c === '"') { for (i++; i < source.length && source[i] !== '"'; i++) if (source[i] === '\\') i++; }
    else if ('([{'.includes(c)) { if (depth++ === 0) start = i; }
    else if (')]}'.includes(c) && depth > 0 && --depth === 0) {
      const form = source.slice(start, i + 1);
      const m = form.match(/^\(def\s+(?:\^\S+\s+)*([^\s()\[\]{}]+)/);
      if (m) forms.set(m[1], form.replace(/\s+/g, ' '));
    }
  }
  return forms;
}

let lastRun = null; // {ns, forms} of the last successful run

// Names of the restart forms that differ from the last run of ns.
function changedRestartForms(ns, forms) {
  if (lastRun?.ns !== ns) return [];
  const names = new Set([...forms.keys(), ...lastRun.forms.keys()]);
  return [...names].filter((n) => forms.get(n) !== lastRun.forms.get(n));
}

// --- Run ----------------------------------------------------------------------

let running = false;
let queued = null;
const strength = { false: 0, true: 1, fresh: 2 };

// mode: false hot reloads, true hot restarts, 'fresh' replaces the sandbox.
// Samples run fresh: they may share a namespace (the form samples all use
// sample.form), and hot restarts in one sandbox slow down as they pile up.
async function run(mode) {
  if (running) {
    if (queued === null || strength[mode] > strength[queued]) queued = mode;
    return;
  }
  running = true;
  ui.run.disabled = ui.restart.disabled = true;
  for (const s of ['cljd', 'ddc', 'run']) step(s, null);
  try {
    step('cljd', 'busy');
    status('Compiling ClojureDart…');
    const t0 = performance.now();
    const source = editor.state.doc.toString();
    const result = await compileCljd(source);
    if (result.error) {
      step('cljd', 'fail');
      const line = Number(result.error.match(/line:? (\d+)/)?.[1]) || null;
      const effects = [setErrorLine.of(line)];
      if (line && line <= editor.state.doc.lines) {
        effects.push(EditorView.scrollIntoView(editor.state.doc.line(line).from, { y: 'center' }));
      }
      editor.dispatch({ effects });
      log('error', result.error);
      status('ClojureDart error');
      return;
    }
    editor.dispatch({ effects: setErrorLine.of(null) });
    step('cljd', 'done');
    const cljdTime = result.ms === undefined ? ms(t0) : `${Math.round(result.ms)} ms`;
    ui.dart.textContent = result.files[`lib/${result.lib}`];
    ui.deviceTitle.textContent = result.ns;

    step('ddc', 'busy');
    status('Waiting for Dart SDK…');
    const runtime = await booted;
    status('Compiling Dart in browser…');
    const t1 = performance.now();
    if (mode === 'fresh') await runtime.stop();
    const forms = restartForms(source);
    const changed = mode ? [] : changedRestartForms(result.ns, forms);
    if (changed.length) {
      log('info', `Hot restarting: ${changed.join(', ')} changed, and hot reload keeps the values of top-level defs.`);
    }
    const how = await runtime.run(result.files, result.ns, result.lib, ui.preview, !!mode || changed.length > 0, (level, message) => {
      // cljd.flutter prints a REPL handshake marker on start; it is not app output.
      if (message.trim() !== '[* RDY)_') log(level === 'log' ? '' : level, message);
    });
    step('ddc', 'done');
    step('run', 'done');
    ui.placeholder.classList.add('hidden');
    const verb = { run: 'Started', reload: 'Hot reloaded', restart: 'Hot restarted' }[how];
    lastRun = { ns: result.ns, forms };
    log('ok', `${verb} ${result.ns} · cljd→Dart ${cljdTime} (${result.where}) · Dart→JS ${secs(t1)} (browser)`);
    status(`${verb} · ${secs(t0)}`);
  } catch (e) {
    for (const s of ['ddc', 'run']) if (document.querySelector(`.step[data-step="${s}"]`).classList.contains('busy')) step(s, 'fail');
    log('error', e.message ?? String(e));
    status('Dart error');
  } finally {
    running = false;
    ui.run.disabled = ui.restart.disabled = false;
    if (queued !== null) {
      const r = queued;
      queued = null;
      run(r);
    }
  }
}

ui.run.addEventListener('click', () => run(false));
ui.restart.addEventListener('click', () => run(true));

// --- Start --------------------------------------------------------------------

samples = await fetch('samples.json').then((r) => r.json());
select(samples.find((s) => s.id === location.hash.slice(1)) ?? samples[0]);
ui.run.disabled = ui.restart.disabled = false;
status('Booting Dart SDK…');
run(false);
