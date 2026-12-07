import { validateDays, normalizeTopicId } from './filter/policy.js';
import { callApi, showStatus, formatTime } from './filter/ui.js';

export async function initOptions(document, api) {
  const input = document.querySelector('#retention-days');
  const restoreAll = document.querySelector('#restore-all');
  const more = document.querySelector('#load-more');
  const history = document.querySelector('#history');
  let nextCursor = null;
  let generation = 0;
  let initialized = false;

  function renderRecord(record) {
    const id = normalizeTopicId(record.topicId);
    const item = document.createElement('li');
    const details = document.createElement('div');
    const link = document.createElement('a');
    link.href = `https://linux.sb/topic/${id}`;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.textContent = `帖子 #${id} ↗`;
    const time = document.createElement('p');
    time.className = 'record-time';
    time.textContent = `${formatTime(record.hiddenAt)} 收起 · ${formatTime(record.expiresAt)} 恢复`;
    details.append(link, time);
    const button = document.createElement('button');
    button.className = 'secondary';
    button.type = 'button';
    button.dataset.restoreId = id;
    button.textContent = '恢复';
    button.setAttribute('aria-label', `恢复帖子 ${id}`);
    button.addEventListener('click', () => void runAction(button, 'RESTORE', { topicId: id }, '帖子已恢复'));
    item.append(details, button);
    return item;
  }

  async function refresh(append = false) {
    const ticket = ++generation;
    more.disabled = true;
    const data = await callApi(api, 'LIST', { limit: 50, cursor: append ? nextCursor : null });
    if (ticket !== generation) return;
    const items = data.records.map(renderRecord);
    if (append) history.append(...items);
    else history.replaceChildren(...items);
    nextCursor = data.nextCursor;
    more.hidden = !nextCursor;
    more.disabled = false;
    restoreAll.disabled = data.total === 0;
    document.querySelector('#summary').textContent = `共 ${data.total} 条记录 · 当前保留 ${data.retentionDays} 天`;
    document.querySelector('#empty-state').hidden = data.total !== 0;
    if (!initialized) { input.value = String(data.retentionDays); initialized = true; }
  }

  async function runAction(button, action, payload, success) {
    button.disabled = true;
    let committed = false;
    try {
      await callApi(api, action, payload);
      committed = true;
      await refresh();
      showStatus(document, success);
    } catch (error) {
      showStatus(document, committed ? `${success}；记录已更新，但列表读取失败，请刷新页面：${error.message}` : `操作失败：${error.message}`, true);
    } finally {
      if (button !== restoreAll || history.children.length) button.disabled = false;
    }
  }

  document.querySelector('#settings-form').addEventListener('submit', event => {
    event.preventDefault();
    try {
      const days = validateDays(input.value);
      input.removeAttribute('aria-invalid');
      void runAction(document.querySelector('#save-settings'), 'SET_RETENTION', { days }, `已保存：隐藏 ${days} 天后自动恢复`);
    } catch (error) {
      input.setAttribute('aria-invalid', 'true');
      input.focus();
      showStatus(document, error.message, true);
    }
  });
  restoreAll.addEventListener('click', () => void runAction(restoreAll, 'RESTORE_ALL', {}, '已清空全部隐藏记录，若列表未更新请刷新页面'));
  more.addEventListener('click', () => {
    void refresh(true).catch(error => { more.disabled = false; showStatus(document, error.message, true); });
  });
  api.runtime.onMessage.addListener(message => {
    if (message?.channel === 'linux-sb-post-filter' && message.action === 'CHANGED') {
      void refresh().catch(error => showStatus(document, error.message, true));
    }
  });
  try { await refresh(); }
  catch (error) { showStatus(document, `读取失败：${error.message}`, true); }
}

if (typeof document !== 'undefined' && typeof chrome !== 'undefined') {
  void initOptions(document, chrome);
}
