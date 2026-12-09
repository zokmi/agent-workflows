// @ts-check
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, parse, resolve } from 'node:path';
import { safeRealPath } from './paths.mjs';

/**
 * @typedef {object} Reader
 * @property {(path: string) => 'dir' | 'file' | undefined} kind 追蹤連結後的路徑類型；不存在或不允許時為 undefined
 * @property {(dir: string) => string[]} list 目錄下的項目名稱；不存在或不允許時為空陣列
 * @property {(path: string) => string | undefined} readText 讀取文字並去除 UTF-8 BOM；失敗或不允許時為 undefined
 * @property {(path: string) => any} readJson 讀取 JSON；失敗、格式錯誤或不允許時為 undefined
 */

/**
 * 建立檔案讀取器。指定 guard 時代表來源不可信（專案或第三方插件）：每次 stat、readdir、讀檔前，
 * 都先確認路徑與其中的連結留在 guard 目錄內，並改用展開連結後的實際路徑存取，避免連到遠端共享或讀取範圍外的檔案。
 * @param {string} [guard] 不可信來源的根目錄；省略時不檢查（使用者自己的目錄）
 * @returns {Reader}
 */
export function createReader(guard) {
  /** 取得允許存取的實際路徑；不允許時回傳 undefined。 @param {string} path */
  const allow = (path) => (guard ? safeRealPath(path, [guard]) : path);
  /** @type {Reader['readText']} */
  const readText = (path) => {
    const real = allow(path);
    if (real === undefined) return undefined;
    try {
      return readFileSync(real, 'utf8').replace(/^﻿/, '');
    } catch {
      return undefined;
    }
  };
  return {
    kind(path) {
      const real = allow(path);
      if (real === undefined) return undefined;
      try {
        const stat = statSync(real);
        return stat.isDirectory() ? 'dir' : stat.isFile() ? 'file' : undefined;
      } catch {
        return undefined;
      }
    },
    list(dir) {
      const real = allow(dir);
      if (real === undefined) return [];
      try {
        return readdirSync(real);
      } catch {
        return [];
      }
    },
    readText,
    readJson(path) {
      const text = readText(path);
      if (text === undefined) return undefined;
      try {
        return JSON.parse(text);
      } catch {
        return undefined;
      }
    },
  };
}

/**
 * @typedef {object} Entry
 * @property {string} path 項目展開連結後的實際路徑
 * @property {Reader} reader 以該實際路徑為 guard 根的讀取器
 */

/**
 * 列出使用者層級目錄（如 `~/.claude/skills`）下的各項目。項目本身可以是使用者建立的連結，但不得指向遠端共享；
 * 項目內容常來自第三方（clone 或安裝工具放入），所以每個項目各自以實際路徑為 guard 根，內部連結不得跳出該項目。
 * @param {string} dir 使用者層級目錄
 * @returns {Entry[]}
 */
export function userEntries(dir) {
  const drive = [parse(resolve(dir)).root];
  return createReader().list(dir).flatMap((name) => {
    const real = safeRealPath(join(dir, name), drive);
    return real ? [{ path: real, reader: createReader(real) }] : [];
  });
}
