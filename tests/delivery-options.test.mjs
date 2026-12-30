import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';

test('審查模式解析獨立於 Git 與程序參數', async () => {
  const source = new URL('../skills/delivery-review/lib/options.mjs', import.meta.url);
  assert.ok(existsSync(source), '應提供可獨立驗證的參數模組');
  const { parseRequest } = await import(source.href);
  const hash = 'a'.repeat(64);
  const auth = ['--expect',hash,'--session','file','--agent','codex','--review-checks','checks',
    '--session-id','cx','--proof-files','files'];
  for (const [mode,...args] of [
    ['snapshot'], ['plan','--session','-'], ['verify','--verify','--explain'],
    ['capture','--capture'], ['preview','--check-equivalence'],
    ['record','--expect',hash,'--record','code-review='+hash],
    ['baseline',...auth,'--baseline',hash,'--record','code-review='+hash],
    ['reuse',...auth,'--reuse',hash],
  ]) {
    const argv = Object.freeze(['HEAD','--security',...args]);
    const request = parseRequest(argv);
    assert.equal(request.mode,mode);
    assert.deepEqual([...request.flags],['--security']);
  }
  for (const args of [['--explain'],['--verify','--capture'],['--session','-','--verify'],
    ['--allow-target-advance'],['--expect','bad'],['--reuse',hash],['--session-id','cx'],
    ['--record'],['--verify','--verify'],['--allow-reviewer','code-review','x']]) {
    assert.throws(() => parseRequest(['HEAD',...args]),args.join(' '));
  }
});
