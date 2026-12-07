import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { JSDOM } from 'jsdom';
import { Script } from 'node:vm';
import { fileURLToPath } from 'node:url';

const sourcePath = new URL('../src/content.js', import.meta.url);
const source = await readFile(sourcePath, 'utf8').catch(() => '');
const row = (id) => `<li class="post-item"><div class="post-body"><a class="post-title" href="/topic/${id}?p=2">帖子 ${id}</a></div></li>`;
const flush = async () => { for (let i = 0; i < 6; i++) await new Promise(setImmediate); };

async function setup(t, { hidden = [], failHide = false, html = row('12') + row('34') } = {}) {
  const dom = new JSDOM(`<ul class="post-list">${html}</ul>`, { url: 'https://linux.sb/', runScripts: 'outside-only' });
  t.after(() => dom.window.close());
  const records = new Map(hidden.map(id => [id, { topicId: id, hiddenAt: Date.now(), expiresAt: Date.now() + 86400000 }]));
  const calls = [];
  const listeners = [];
  dom.window.chrome = { runtime: {
    onMessage: { addListener: fn => listeners.push(fn), removeListener() {} },
    async sendMessage(message) {
      calls.push(message);
      if (message.action === 'LOOKUP') return { ok: true, data: { records: message.topicIds.flatMap(id => records.has(id) ? [records.get(id)] : []), retentionDays: 10 } };
      if (message.action === 'HIDE') {
        if (failHide) return { ok: false, error: '磁盘写入失败' };
        const record = { topicId: message.topicId, hiddenAt: Date.now(), expiresAt: Date.now() + 86400000 };
        records.set(message.topicId, record);
        return { ok: true, data: record };
      }
      if (message.action === 'RESTORE') records.delete(message.topicId);
      return { ok: true, data: {} };
    }
  } };
  new Script(source, { filename: fileURLToPath(sourcePath) }).runInContext(dom.getInternalVMContext());
  await flush();
  return { window: dom.window, document: dom.window.document, records, calls, listeners,
    async changed() { listeners.forEach(fn => fn({ channel: 'linux-sb-post-filter', action: 'CHANGED' })); await flush(); } };
}

const hidden = element => element.dataset.lsbFilterHidden === 'true';

test('adds a labelled button to each real topic row without changing links', async t => {
  const { document } = await setup(t);
  assert.equal(document.querySelectorAll('.lsb-filter-hide').length, 2);
  assert.match(document.querySelector('.lsb-filter-hide').getAttribute('aria-label'), /隐藏/);
  assert.equal(document.querySelector('.post-title').getAttribute('href'), '/topic/12?p=2');
});

test('loads saved hidden IDs when entering a list again', async t => {
  const { document } = await setup(t, { hidden: ['12'] });
  const rows = document.querySelectorAll('.post-item');
  assert.equal(hidden(rows[0]), true);
  assert.equal(hidden(rows[1]), false);
});

test('persists before hiding and supports undo without leaving the list', async t => {
  const context = await setup(t);
  context.document.querySelector('.lsb-filter-hide')?.click();
  await flush();
  assert.equal(context.records.has('12'), true);
  assert.equal(hidden(context.document.querySelector('.post-item')), true);
  const undo = context.document.querySelector('[data-lsb-undo]');
  assert.ok(undo, 'visible undo button');
  undo.click();
  await flush();
  assert.equal(context.records.has('12'), false);
  assert.equal(hidden(context.document.querySelector('.post-item')), false);
});

test('failed persistence leaves the topic visible and reports an error', async t => {
  const context = await setup(t, { failHide: true });
  assert.ok(context.document.querySelector('.lsb-filter-hide'));
  context.document.querySelector('.lsb-filter-hide').click();
  await flush();
  assert.equal(hidden(context.document.querySelector('.post-item')), false);
  assert.match(context.document.querySelector('[data-lsb-notice]')?.textContent ?? '', /失败/);
});

test('handles dynamically added rows and does not duplicate buttons', async t => {
  const context = await setup(t, { hidden: ['56'] });
  const list = context.document.querySelector('.post-list');
  list.insertAdjacentHTML('beforeend', row('56'));
  await flush();
  assert.equal(context.document.querySelectorAll('.lsb-filter-hide').length, 3);
  assert.equal(hidden(list.lastElementChild), true);
  list.firstElementChild.append(context.document.createElement('span'));
  await flush();
  assert.equal(context.document.querySelectorAll('.lsb-filter-hide').length, 3);
  const lastLookup = context.calls.filter(call => call.action === 'LOOKUP').at(-1);
  assert.deepEqual([...lastLookup.topicIds], ['56'], 'new nodes should not re-query the full page');
});

test('restore-all notifications restore existing DOM rows immediately', async t => {
  const context = await setup(t, { hidden: ['12', '34'] });
  assert.equal([...context.document.querySelectorAll('.post-item')].every(hidden), true);
  context.records.clear();
  await context.changed();
  assert.equal([...context.document.querySelectorAll('.post-item')].some(hidden), false);
});

test('recycled topic row uses its new href instead of retaining the old hidden ID', async t => {
  const context = await setup(t, { hidden: ['12'] });
  const element = context.document.querySelector('.post-item');
  element.querySelector('.post-title').setAttribute('href', '/topic/56');
  await flush();
  assert.equal(hidden(element), false);
  element.querySelector('.lsb-filter-hide')?.click();
  await flush();
  assert.equal(context.records.has('56'), true);
});

test('ignores malformed topic links and never removes article bodies', async t => {
  const context = await setup(t, { html: '<li class="post-item"><a class="post-title" href="https://evil.example/topic/12">外部链接</a></li><article id="body">原帖正文</article>' });
  assert.equal(context.document.querySelectorAll('.lsb-filter-hide').length, 0);
  assert.equal(context.document.querySelector('#body').textContent, '原帖正文');
});

test('a hidden duplicate topic is filtered in every matching row', async t => {
  const context = await setup(t, { html: row('12') + row('12') });
  assert.equal(context.document.querySelectorAll('.lsb-filter-hide').length, 2);
  context.document.querySelector('.lsb-filter-hide').click();
  await flush();
  assert.equal([...context.document.querySelectorAll('.post-item')].every(hidden), true);
});

test('visibility change rechecks expired records after a sleeping tab resumes', async t => {
  const context = await setup(t, { hidden: ['12'] });
  assert.equal(hidden(context.document.querySelector('.post-item')), true);
  context.records.clear();
  Object.defineProperty(context.document, 'visibilityState', { value: 'visible', configurable: true });
  context.document.dispatchEvent(new context.window.Event('visibilitychange'));
  await flush();
  assert.equal(hidden(context.document.querySelector('.post-item')), false);
});
