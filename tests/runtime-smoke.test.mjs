import test from 'node:test';
import assert from 'node:assert/strict';
import { verifyTrace, probe } from '../scripts/runtime-smoke.mjs';

test('兩端執行證據必須包含指定命令和正確的工具結果，拒絕僅有對話宣稱或其他命令', () => {
  const command = 'node example.mjs', expected = '{"version":1}';
  const codex = [{type:'item.completed',item:{type:'command_execution',command,exit_code:0,aggregated_output:expected}}];
  for (const [wrapped, valid] of [[`echo '${command}'`,false], [`/bin/bash -lc '${command}'`,true],
    [`"C:/Program Files/pwsh.exe" -Command '${command}'`,true]]) {
    const item = { ...codex[0].item, command:wrapped };
    assert.equal(verifyTrace('codex',[{...codex[0],item}],command,expected),valid);
  }
  const claude = [
    {type:'assistant',message:{content:[{type:'tool_use',name:'Bash',id:'1',input:{command}}]}},
    {type:'user',message:{content:[{type:'tool_result',tool_use_id:'1',content:expected}]}},
  ];
  for (const [agent, rows] of [['claude',claude],['codex',codex]]) {
    assert.equal(verifyTrace(agent,rows,command,expected),true);
    const extra = JSON.parse(JSON.stringify(rows).replace(command, 'other'));
    for (const bad of [[...extra,...rows],[...rows,...extra],[...rows,...rows]]) {
      assert.equal(verifyTrace(agent,bad,command,expected),false);
    }
    assert.equal(verifyTrace(agent,rows,command,'{}'),false);
    assert.equal(verifyTrace(agent,rows,'other',expected),false);
    assert.equal(verifyTrace(agent,[{type:'result',result:expected}],command,expected),false);
  }
});

test('離線探測使用隔離技能及合成報告，不呼叫模型', () => {
  for (const agent of ['claude','codex']) assert.equal(probe(agent,false).state,'offline');
});

test('子程序只繼承必要的系統變數', async () => {
  const { probeEnv } = await import('../scripts/runtime-smoke.mjs');
  assert.deepEqual(probeEnv({ Path:'bin', HOME:'user', GH_TOKEN:'private', NODE_OPTIONS:'private',
    CODEX_WINDOWS_REGISTERED_CORE:'1', DB_PASSWORD:'private' }), { Path:'bin', HOME:'user' });
});
