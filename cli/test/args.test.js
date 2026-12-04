import test from 'node:test';
import assert from 'node:assert/strict';
import { flagBool, flagNumber, parseArgv, resolveCommand } from '../src/args.js';

test('解析 --key value 与 --key=value', () => {
  const parsed = parseArgv(['doc', 'put', 'a.md', '--file', './a.md', '--kb=产品']);
  assert.deepEqual(parsed.errors, []);
  assert.equal(parsed.flags.file, './a.md');
  assert.equal(parsed.flags.kb, '产品');
  assert.deepEqual(parsed.positionals, ['doc', 'put', 'a.md']);
});

test('布尔参数不吃下一个参数', () => {
  const parsed = parseArgv(['import', './资料', '--dry-run', '--target', '迁移']);
  assert.equal(parsed.flags['dry-run'], true);
  assert.equal(parsed.flags.target, '迁移');
  assert.deepEqual(parsed.positionals, ['import', './资料']);
});

test('-- 之后的内容按位置参数处理', () => {
  const parsed = parseArgv(['doc', 'get', '--', '--奇怪的名字.md']);
  assert.equal(parsed.flags.json, undefined);
  assert.deepEqual(parsed.positionals, ['doc', 'get', '--奇怪的名字.md']);
});

test('未知参数直接报错，避免 --targt 静默落空', () => {
  const parsed = parseArgv(['import', './资料', '--targt', '迁移']);
  assert.equal(parsed.errors.length, 1);
  assert.match(parsed.errors[0], /targt/);
});

test('camelCase 参数归一成 kebab-case', () => {
  const parsed = parseArgv(['import', './资料', '--dryRun']);
  assert.equal(parsed.flags['dry-run'], true);
});

test('命令分组解析', () => {
  assert.deepEqual(resolveCommand(['doc', 'put', 'a.md']), { command: 'doc.put', args: ['a.md'] });
  assert.deepEqual(resolveCommand(['import', './资料']), { command: 'import', args: ['./资料'] });
  assert.deepEqual(resolveCommand(['kb']), { command: 'kb.help', args: [] });
  assert.deepEqual(resolveCommand([]), { command: 'help', args: [] });
});

test('flag 辅助函数', () => {
  assert.equal(flagBool({ yes: 'false' }, 'yes'), false);
  assert.equal(flagBool({ yes: '1' }, 'yes'), true);
  assert.equal(flagNumber({ 'batch-size': '200' }, 'batch-size', 500), 200);
  assert.equal(flagNumber({}, 'batch-size', 500), 500);
});
