// @ts-check
/** @typedef {import('./light-checker.mjs').Diagnostic} Diagnostic */
/** @typedef {{files:string[], diagnostics:Diagnostic[], notices:string[]}} CheckResult */

/** 以單行顯示檔名及訊息，避免控制字元改變終端呈現。 @param {string} value */
export function display(value) {
  return value.replace(/[\x00-\x1f\x7f-\x9f\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069]/g,' ').slice(0,512);
}

/** 依序處理個別通知，再限制總行數與單行長度。 @param {string[]} values */
export function hookLines(values) { return values.slice(0,24).map(display); }

/** 彙整各檔結果，再列前幾筆診斷與工具提示。 @param {CheckResult} result @param {number} [limit] */
export function summarize(result,limit=10) {
  const counts = new Map(result.files.map(p=>[p,{error:0,warning:0}]));
  for (const d of result.diagnostics) {
    const counter = counts.get(d.path) ?? {error:0,warning:0};
    counter[d.severity]++;
    counts.set(d.path,counter);
  }
  const lines = [...counts].map(([p,c])=>display(p)+'　錯誤 '+c.error+'，警告 '+c.warning);
  for (const d of result.diagnostics.slice(0,Math.max(0,limit))) {
    lines.push(display(d.path)+':'+d.line+':'+d.column+' '+(d.severity==='error'?'錯誤':'警告')+' ['+display(d.rule)+'] '+display(d.message));
  }
  lines.push(...result.notices.map(display));
  return lines.join('\n');
}
