import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const skill = new URL('../skills/sql-migration-review/SKILL.md', import.meta.url);

test('SQL 技能提供可探索的入口，分開靜態審查和授權實測', async () => {
  const text = await readFile(skill, 'utf8');
  assert.match(text, /^---\r?\nname: sql-migration-review\r?\ndescription: .*SQL.*\r?\n---/);
  assert.match(text, /唯讀.*不連線/);
  assert.match(text, /授權.*隔離/);
  assert.match(text, /未驗.*不得.*通過/);
  assert.match(text, /來源.*交付.*SHA-256/);
});

test('驗證矩陣對五種情境分別要求具體的驗證證據', async () => {
  const text = await readFile(skill, 'utf8');
  assert.match(text, /^\| 表不存在 .*建立/m);
  assert.match(text, /^\| 空舊表 .*升級/m);
  assert.match(text, /^\| 非空舊表 .*THROW.*rollback.*資料.*結構/m);
  assert.match(text, /^\| 已升級重跑 .*重複/m);
  assert.match(text, /^\| 中途失敗 .*非零.*rollback/m);
});
