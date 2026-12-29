// Entrypoint of the self-hosted cljd compiler on the web, built by
// selfhost-build.sh with dart2wasm and run in a Web Worker
// (web/src/cljd_worker.js). It exposes `globalThis.cljdpadCompiler` with:
//   load(snapshotEdn, analyzerEdn) -> ms spent loading
//   compile(source) -> [ns, libPath, dart] or [null, null, error]
import 'dart:js_interop';
import 'dart:js_interop_unsafe';

import 'package:cljdpad_compile/cljd-out/cljdpad/selfhosted.dart' as selfhosted;

void main() {
  final api = JSObject()
    ..['load'] = ((JSString snapshot, JSString analyzer) {
      final sw = Stopwatch()..start();
      selfhosted.load_state$BANG_(snapshot.toDart, analyzer.toDart);
      return sw.elapsedMilliseconds.toJS;
    }).toJS
    ..['compile'] = ((JSString source) {
      final r = selfhosted.compile_source(source.toDart) as List;
      return [for (final x in r) (x as String?)?.toJS].toJS;
    }).toJS;
  globalContext['cljdpadCompiler'] = api;
}
