import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { mimeTypeFor, nameProblem, planBatches, walkDirectory } from '../src/scan.js';

async function makeTree() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'minidocs-scan-'));
  const source = path.join(root, '资料');
  await fs.mkdir(path.join(source, 'sub'), { recursive: true });
  await fs.mkdir(path.join(source, '.git'), { recursive: true });
  await fs.mkdir(path.join(source, 'node_modules'), { recursive: true });
  await fs.writeFile(path.join(source, 'a.md'), '# a');
  await fs.writeFile(path.join(source, '图.png'), 'png');
  await fs.writeFile(path.join(source, 'notes.txt'), 'x');
  await fs.writeFile(path.join(source, '.DS_Store'), 'x');
  await fs.writeFile(path.join(source, '.git', 'config'), 'x');
  await fs.writeFile(path.join(source, 'node_modules', 'x.js'), 'x');
  await fs.writeFile(path.join(source, 'sub', 'b.md'), '# b');
  return { root, source };
}

test('目录遍历只收 Markdown 与图片，并给出跳过原因', async () => {
  const { root, source } = await makeTree();
  try {
    const { files, skipped } = await walkDirectory(source);
    const rels = files.map((file) => file.rel).sort();
    assert.deepEqual(rels, ['a.md', 'sub/b.md', '图.png']);
    for (const file of files) assert.equal(path.isAbsolute(file.abs), true);

    const skippedPaths = skipped.map((item) => item.path);
    assert.ok(skippedPaths.includes('notes.txt'));
    assert.ok(skippedPaths.includes('.DS_Store'));
    assert.ok(skippedPaths.includes('.git/'));
    assert.ok(skippedPaths.includes('node_modules/'));
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('名称规则与服务端保持一致', () => {
  assert.equal(nameProblem('正常.md'), '');
  assert.match(nameProblem('.env'), /隐藏/);
  assert.match(nameProblem('a:b.md'), /非法字符/);
  assert.match(nameProblem('con.md'), /保留名/);
  assert.match(nameProblem('末尾点.'), /点或空格/);
});

test('上传 MIME 与扩展名一致（服务端图片校验会看 Content-Type）', () => {
  assert.equal(mimeTypeFor('图.PNG'), 'image/png');
  assert.equal(mimeTypeFor('a.jpg'), 'image/jpeg');
  assert.equal(mimeTypeFor('a.md'), 'text/markdown; charset=utf-8');
  assert.equal(mimeTypeFor('a.zip'), 'application/octet-stream');
});

test('分批同时受条目数与体积约束', () => {
  const items = [10, 10, 10, 10, 10].map((size, index) => ({ rel: `${index}.md`, size }));
  const byCount = planBatches(items, { maxFiles: 2, maxBytes: 1e9 });
  assert.deepEqual(byCount.map((batch) => batch.items.length), [2, 2, 1]);

  const byBytes = planBatches(items, { maxFiles: 100, maxBytes: 25 });
  assert.deepEqual(byBytes.map((batch) => batch.items.length), [2, 2, 1]);
  assert.equal(byBytes[0].bytes, 20);
});

test('单文件超过体积上限时独占一批', () => {
  const batches = planBatches([{ rel: 'big.png', size: 100 }], { maxFiles: 10, maxBytes: 10 });
  assert.equal(batches.length, 1);
  assert.equal(batches[0].items.length, 1);
});
