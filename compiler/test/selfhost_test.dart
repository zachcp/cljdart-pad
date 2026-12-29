// Runs the self-hosted (Dart) cljd compiler on every .cljd file under
// $CLJD_SAMPLES and writes the Dart it emits to $CLJD_OUT. Uses flutter test
// because the cljd runtime imports package:flutter.
//
//   CLJD_SAMPLES=... CLJD_OUT=... flutter test test/selfhost_test.dart
import 'dart:io';

import 'package:cljdpad_compile/cljd-out/cljdpad/selfhosted.dart' as selfhosted;
import 'package:flutter_test/flutter_test.dart';

void main() {
  test('self-hosted compiler compiles the samples', () {
    final env = Platform.environment;
    final out = Directory(env['CLJD_OUT']!)..createSync(recursive: true);
    var sw = Stopwatch()..start();
    selfhosted.load_state$BANG_(
      File('selfhost-out/snapshot.edn').readAsStringSync(),
      File('selfhost-out/analyzer.edn').readAsStringSync(),
    );
    selfhosted.debug$BANG_();
    print('loaded state in ${sw.elapsedMilliseconds} ms');
    final sources = Directory(env['CLJD_SAMPLES']!)
        .listSync(recursive: true)
        .whereType<File>()
        .where((f) => f.path.endsWith('.cljd') && !f.path.contains('test'))
        .toList()
      ..sort((a, b) => a.path.compareTo(b.path));
    var failed = 0;
    for (final f in sources) {
      sw = Stopwatch()..start();
      final r = selfhosted.compile_source(f.readAsStringSync()) as List;
      final name = f.path.split('/samples/').last.split('/').first;
      if (r[0] == null) {
        failed++;
        print('FAIL $name: ${r[2]}');
      } else {
        File('${out.path}/${r[1]}')
          ..createSync(recursive: true)
          ..writeAsStringSync(r[2] as String);
        print('ok   $name ${r[0]} ${sw.elapsedMilliseconds} ms');
      }
    }
    print('$failed of ${sources.length} failed');
  }, timeout: Timeout.none);
}
