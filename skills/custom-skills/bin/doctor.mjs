import { join } from 'node:path';
import { lstatSync } from 'node:fs';
import { agents, conflicts } from './publish.mjs';
import { local, snapshot } from './source.mjs';
import { restore, versions } from './versions.mjs';
import { pathKey } from '../../agent-roster/lib/paths.mjs';

/** 僅回傳固定問題代碼，不輸出來源位置、引用名稱或文件內容。 */
export function doctor({home,project,agent,data,core,available}) {
  const findings = [];
  let checked = 0;
  for (const [i,item] of data.sources.entries()) {
    if (project && (!item.project || pathKey(item.project) !== pathKey(project))) continue;
    if (agent && !item.agents.includes(agent)) continue;
    checked++;
    const {name,digest,installed} = item;
    const add = (code,side,version) => findings.push({index:i+1,name,code,agent:side,version});
    if (core.has(name)) add('reserved-name');
    try {
      if (snapshot(item.path,name).digest !== digest) add('source-changed');
    } catch (error) { add(error.code === 'ENOENT' ? 'source-missing' : 'source-invalid'); }
    const history = new Set(versions(item).map(v=>v.digest));
    for (const version of history) {
      try { restore(home,item,version); }
      catch { add('history-invalid',undefined,version); }
    }
    if (!history.has(digest)) add('history-missing');
    for (const side of agent ? [agent] : item.agents) {
      const enabled = item.enabled.includes(side);
      if (enabled && installed[side] !== digest) add('version-skew',side);
      if (enabled && installed[side] !== digest && !history.has(installed[side])) add('history-missing',side);
      try {
        const path = local(join(item.project ?? home,agents[side],'skills',name));
        const present = !!lstatSync(path,{throwIfNoEntry:false});
        if ((!enabled && present) || conflicts(home,item,side,data,available[side],enabled && present)) {
          add('name-conflict',side);
        }
        if (enabled && !present) add('copy-missing',side);
        if (enabled && present && snapshot(path,name).digest !== installed[side]) add('copy-changed',side);
      } catch { add('copy-invalid',side); }
    }
  }
  return {action:'doctor',checked,findings,sessionChecks:Object.keys(available).filter(a=>available[a] !== undefined)};
}
