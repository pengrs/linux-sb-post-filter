import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { Script } from 'node:vm';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';
const sourcePath = new URL('../src/content.js', import.meta.url);
const source = await readFile(sourcePath, 'utf8');
const flush = async () => { for (let i = 0; i < 8; i++) await new Promise(setImmediate); };
const initial = '<ul class="post-list"><li class="post-item"><a class="post-title" href="/topic/12">帖子</a></li></ul>';

async function start(t, handler) {
  const dom = new JSDOM(initial, { url: 'https://linux.sb/', runScripts: 'outside-only' });
  t.after(() => dom.window.close());
  const timers = new Map();
  let serial = 0;
  let now = 1000000000;
  dom.window.Date.now = () => now;
  dom.window.setTimeout = (fn, delay) => { timers.set(++serial, { fn, delay }); return serial; };
  dom.window.clearTimeout = id => timers.delete(id);
  dom.window.chrome = { runtime: { onMessage: { addListener() {} }, sendMessage: handler } };
  new Script(source, { filename: fileURLToPath(sourcePath) }).runInContext(dom.getInternalVMContext());
  await flush();
  return { document: dom.window.document, window: dom.window, timers, setNow(value) { now = value; } };
}
const ok = records => ({ ok: true, data: { records, retentionDays: 10 } });
const record = { topicId: '12', hiddenAt: 1000000000, expiresAt: 1000000100 };

test('a stale response cannot override a new registration of the same row and ID', async t => {
  let release;
  let reads = 0;
  const deferred = new Promise(resolve => { release = resolve; });
  const context = await start(t, message => message.action === 'LOOKUP' && ++reads === 1 ? deferred : Promise.resolve(ok([])));
  const row = context.document.querySelector('.post-item');
  row.innerHTML = '<a class="post-title" href="/topic/12">重新渲染后的帖子</a>';
  await flush();
  assert.notEqual(row.dataset.lsbFilterHidden, 'true');
  release(ok([record]));
  await flush();
  assert.notEqual(row.dataset.lsbFilterHidden, 'true', 'the oldest lifecycle must not re-hide a restored row');
});

test('reinserted and repurposed nodes lose stale buttons and hidden attributes even if reads fail', async t => {
  let fail = false;
  const context = await start(t, async () => fail ? { ok: false, error: '读取失败' } : ok([record]));
  const row = context.document.querySelector('.post-item');
  row.remove();
  await flush();
  row.querySelector('.post-title').setAttribute('href', '/topic/34');
  fail = true;
  context.document.querySelector('.post-list').append(row);
  await flush();
  assert.equal(row.querySelectorAll('.lsb-filter-hide').length, 1);
  assert.notEqual(row.dataset.lsbFilterHidden, 'true');
});

test('locally known expiry restores a row even when the background read fails', async t => {
  let fail = false;
  const context = await start(t, async () => fail ? { ok: false, error: '后台暂不可用' } : ok([record]));
  const row = context.document.querySelector('.post-item');
  assert.equal(row.dataset.lsbFilterHidden, 'true');
  const expiry = [...context.timers.values()].find(timer => timer.delay < 1000);
  assert.ok(expiry, 'expiry timer must be scheduled');
  fail = true;
  context.setNow(record.expiresAt + 1);
  expiry.fn();
  await flush();
  assert.notEqual(row.dataset.lsbFilterHidden, 'true');
});

test('a committed hide followed by a failed read is not reported as a failed write', async t => {
  let committed = false;
  const context = await start(t, async message => {
    if (message.action === 'HIDE') { committed = true; return { ok: true, data: record }; }
    return committed ? { ok: false, error: '读取失败' } : ok([]);
  });
  context.document.querySelector('.lsb-filter-hide').click();
  await flush();
  assert.equal(committed, true);
  assert.equal(context.document.querySelector('.post-item').dataset.lsbFilterHidden, 'true', 'the acknowledged saved row must be hidden even if refresh fails');
  const text = context.document.querySelector('[data-lsb-notice]').textContent;
  assert.match(text, /已保存/);
  assert.doesNotMatch(text, /隐藏失败/);
});
