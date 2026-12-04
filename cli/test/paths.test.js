import test from 'node:test';
import assert from 'node:assert/strict';
import { assetPrefixForDoc, displayWidth, fileDirDepth, joinRelative, normalizeRelative, padDisplay } from '../src/paths.js';

test('相对路径归一化', () => {
  assert.equal(normalizeRelative('/指南/入门.md/'), '指南/入门.md');
  assert.equal(normalizeRelative('./a\\b.md'), 'a/b.md');
  assert.equal(normalizeRelative('/'), '');
  assert.equal(normalizeRelative(''), '');
});

test('拒绝越界路径与非法字符', () => {
  assert.throws(() => normalizeRelative('../etc/passwd'), /不合法/);
  assert.throws(() => normalizeRelative('a//b.md'), /不合法/);
  assert.throws(() => normalizeRelative('a:b.md'), /非法字符/);
});

test('拼接与层级', () => {
  assert.equal(joinRelative('资料', '', '指南/a.md'), '资料/指南/a.md');
  assert.equal(fileDirDepth('入门.md'), 0);
  assert.equal(fileDirDepth('指南/进阶/入门.md'), 2);
  assert.equal(assetPrefixForDoc('入门.md'), '');
  assert.equal(assetPrefixForDoc('a/b/入门.md'), '../../');
});

test('中文列宽按两列算', () => {
  assert.equal(displayWidth('ab'), 2);
  assert.equal(displayWidth('中文'), 4);
  assert.equal(padDisplay('中文', 6), '中文  ');
});
