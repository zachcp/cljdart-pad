// Runs compiled ClojureDart in the browser with the DartPad SDK.
//
// The page's JavaScript calls `globalThis.cljdpadRuntime`. The DartPad worker
// (dart2wasm) holds an in-memory workspace with the cljd runtime libraries,
// compiles the Dart that the cljd compile service returns with DDC, and runs
// it in a sandboxed iframe, hot reloading on later runs.
import 'dart:async';
import 'dart:js_interop';
import 'dart:js_interop_unsafe';

import 'package:dartpad/dartpad.dart';
import 'package:web/web.dart' as web;

late final DartPadSdk _sdk;
late final Workspace _workspace;
SandboxedIframe? _iframe;
Sandbox? _sandbox;
String? _runningNs;

/// Writes every `{path: text}` entry of [files] into the workspace.
Future<void> _write(JSObject files) async {
  final map = (files.dartify() as Map).cast<String, String>();
  for (final MapEntry(:key, :value) in map.entries) {
    await _workspace.writeFileFromText(key, value);
  }
}

/// Creates the worker and workspace, writes [files], and resolves packages.
Future<String> _boot(String sdkUrl, JSObject files) async {
  _sdk = DartPadSdk(assetBaseUrl: Uri.parse(sdkUrl));
  final dartpad = await _sdk.dedicatedWorker();
  _workspace = await dartpad.createWorkspace();
  await _write(files);
  final (:log) = await _workspace.pub(command: 'get');
  return log;
}

/// Writes [files], points `lib/main.dart` at [ns], and runs it in
/// [container]. Returns how it ran: `run`, `reload`, or `restart`.
///
/// The first run starts the app. Later runs of the same namespace hot reload,
/// which keeps app state; a different namespace or [restart] hot restarts.
Future<String> _run(
  JSObject files,
  String ns,
  String libPath,
  web.Element container,
  bool restart,
  JSFunction onConsole,
) async {
  await _write(files);
  await _workspace.writeFileFromText(
    'lib/main.dart',
    'export "$libPath" show main;\n',
  );
  final sandbox = _sandbox;
  if (sandbox != null) {
    final reload = !restart && ns == _runningNs;
    _runningNs = ns;
    if (reload) {
      await sandbox.hotReload();
      return 'reload';
    }
    await sandbox.hotRestart();
    return 'restart';
  }
  final iframe = await _sdk.createSandboxedIframe(container);
  final newSandbox = await _workspace.connectSandboxedIframe(iframe.port);
  newSandbox.console.listen((m) {
    onConsole.callAsFunction(null, m.level.protocolName.toJS, m.message.toJS);
  });
  _iframe = iframe;
  _sandbox = newSandbox;
  _runningNs = ns;
  await newSandbox.run('lib/main.dart', mode: 'flutter');
  return 'run';
}

/// Removes the running app so the next run starts fresh.
Future<void> _stop() async {
  final (sandbox, iframe) = (_sandbox, _iframe);
  _sandbox = null;
  _iframe = null;
  _runningNs = null;
  await sandbox?.close();
  await iframe?.close();
}

/// Turns a Dart future into a JS promise that rejects with a readable message.
JSPromise<T> _promise<T extends JSAny?>(Future<T> Function() body) {
  return Future(body).catchError((Object e) {
    final message = switch (e) {
      DartPadException(:final message) => message,
      _ => '$e',
    };
    throw web.DOMException(message, 'DartPadError');
  }).toJS;
}

void main() {
  final api = JSObject()
    ..['boot'] = ((String sdkUrl, JSObject files) =>
            _promise(() async => (await _boot(sdkUrl, files)).toJS))
        .toJS
    ..['run'] = ((
      JSObject files,
      String ns,
      String libPath,
      web.Element container,
      bool restart,
      JSFunction onConsole,
    ) => _promise(
      () async =>
          (await _run(files, ns, libPath, container, restart, onConsole)).toJS,
    )).toJS
    ..['stop'] = (() => _promise<JSAny?>(() async {
      await _stop();
      return null;
    })).toJS;
  globalContext['cljdpadRuntime'] = api;
  globalContext.callMethod('dispatchEvent'.toJS, web.Event('cljdpad-runtime'));
}
