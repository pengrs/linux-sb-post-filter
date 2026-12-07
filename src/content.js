(() => {
  'use strict';
  if (globalThis.__lsbPostFilterLoaded) return;
  globalThis.__lsbPostFilterLoaded = true;

  const CHANNEL = 'linux-sb-post-filter';
  const ROW = 'li.post-item';
  const MAX_BATCH = 200;
  const states = new Map();
  const pending = new Set();
  let scheduled = false;
  let expiryTimer;
  let noticeTimer;
  let retryTimer;
  let retryDelay = 30000;

  async function request(action, payload = {}) {
    const response = await chrome.runtime.sendMessage({ channel: CHANNEL, action, ...payload });
    if (!response?.ok) throw new Error(response?.error || '扩展连接已断开，请刷新页面后重试');
    return response.data;
  }

  function getTopicId(row) {
    const link = row.querySelector('a.post-title[href]');
    if (!link) return null;
    try {
      const url = new URL(link.getAttribute('href'), location.href);
      if (url.origin !== 'https://linux.sb') return null;
      const match = /^\/topic\/(\d{1,16})\/?$/.exec(url.pathname);
      if (!match) return null;
      const number = Number(match[1]);
      return Number.isSafeInteger(number) && number > 0 ? String(number) : null;
    } catch { return null; }
  }

  function showNotice(message, undoId = null) {
    document.querySelector('[data-lsb-notice]')?.remove();
    clearTimeout(noticeTimer);
    const notice = document.createElement('div');
    notice.className = 'lsb-filter-notice';
    notice.dataset.lsbNotice = '';
    notice.setAttribute('role', 'status');
    const text = document.createElement('span');
    text.textContent = message;
    notice.append(text);
    if (undoId) addUndo(notice, undoId);
    const close = document.createElement('button');
    close.type = 'button';
    close.textContent = '×';
    close.setAttribute('aria-label', '关闭提示');
    close.addEventListener('click', () => notice.remove());
    notice.append(close);
    (document.body || document.documentElement).append(notice);
    noticeTimer = setTimeout(() => notice.remove(), 10000);
  }

  function addUndo(notice, topicId) {
    const undo = document.createElement('button');
    undo.type = 'button';
    undo.dataset.lsbUndo = '';
    undo.textContent = '撤销';
    undo.addEventListener('click', async () => {
      undo.disabled = true;
      let restored = false;
      try {
        await request('RESTORE', { topicId });
        restored = true;
        for (const [row, state] of states) {
          if (state.id === topicId) {
            delete row.dataset.lsbFilterHidden;
            states.set(row, { ...state, version: state.version + 1, expiresAt: null });
          }
        }
        await refreshAll();
        showNotice('帖子已恢复');
      } catch (error) {
        showNotice(restored ? `恢复已完成，状态读取失败，请刷新页面：${error.message}` : `恢复失败：${error.message}`);
      }
    });
    notice.append(undo);
  }

  function setLocalVisibility(topicId, hidden, expiresAtValue = null) {
    for (const [row, state] of states) {
      if (state.id !== topicId) continue;
      if (hidden) row.dataset.lsbFilterHidden = 'true';
      else delete row.dataset.lsbFilterHidden;
      states.set(row, { ...state, version: state.version + 1, expiresAt: hidden ? expiresAtValue : null });
    }
    scheduleExpiry();
  }

  async function hideRow(row) {
    const state = states.get(row);
    if (!state || state.button.disabled) return;
    state.button.disabled = true;
    let saved = false;
    try {
      const record = await request('HIDE', { topicId: state.id });
      saved = true;
      setLocalVisibility(state.id, true, record.expiresAt);
      await refreshAll();
      showNotice('已隐藏帖子，到期自动恢复', state.id);
    } catch (error) {
      showNotice(saved ? `隐藏记录已保存，列表读取失败，请刷新页面：${error.message}` : `隐藏失败：${error.message}`, saved ? state.id : null);
    } finally {
      state.button.disabled = false;
    }
  }

  function register(row) {
    const id = getTopicId(row);
    const previous = states.get(row);
    if (previous?.id === id && row.contains(previous.button)) return;
    cleanRow(row);
    if (!id) return;
    const button = document.createElement('button');
    button.className = 'lsb-filter-hide';
    button.type = 'button';
    button.textContent = '×';
    button.title = '隐藏此帖，到期自动恢复';
    button.setAttribute('aria-label', '隐藏此帖');
    button.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      void hideRow(row);
    });
    states.set(row, { id, button, token: Symbol('row-lifecycle'), version: 0, expiresAt: null });
    row.classList.add('lsb-filter-row');
    row.append(button);
    pending.add(row);
    scheduleLookup();
  }

  function collect(root) {
    if (root.nodeType !== 1 && root.nodeType !== 9) return;
    if (root.matches?.(ROW)) register(root);
    root.querySelectorAll(ROW).forEach(register);
  }

  function cleanRow(row) {
    row.querySelectorAll(':scope > .lsb-filter-hide').forEach(button => button.remove());
    delete row.dataset.lsbFilterHidden;
    row.classList.remove('lsb-filter-row');
    states.delete(row);
    pending.delete(row);
  }

  function prune() {
    for (const row of states.keys()) {
      if (!row.isConnected) cleanRow(row);
    }
  }

  function expireLocalRows() {
    for (const [row, state] of states) {
      if (state.expiresAt !== null && state.expiresAt <= Date.now()) {
        delete row.dataset.lsbFilterHidden;
        states.set(row, { ...state, expiresAt: null });
      }
    }
  }

  function scheduleLookup() {
    if (scheduled) return;
    scheduled = true;
    queueMicrotask(() => {
      scheduled = false;
      const rows = [...pending];
      pending.clear();
      void lookup(rows).catch(error => showNotice(`读取隐藏记录失败：${error.message}`));
    });
  }

  async function lookup(rows) {
    prune();
    expireLocalRows();
    const snapshots = rows.flatMap(row => {
      const state = states.get(row);
      if (!state || !row.isConnected) return [];
      const next = { ...state, version: state.version + 1 };
      states.set(row, next);
      return [{ row, id: next.id, token: next.token, version: next.version }];
    });
    try {
      for (let offset = 0; offset < snapshots.length; offset += MAX_BATCH) {
        const batch = snapshots.slice(offset, offset + MAX_BATCH);
        const topicIds = [...new Set(batch.map(item => item.id))];
        const data = await request('LOOKUP', { topicIds });
        const records = new Map(data.records.map(record => [record.topicId, record]));
        applyBatch(batch, records);
      }
      clearTimeout(retryTimer);
      retryDelay = 30000;
    } catch (error) {
      clearTimeout(retryTimer);
      retryTimer = setTimeout(() => void refreshAll().catch(failure => showNotice(failure.message)), retryDelay);
      retryDelay = Math.min(retryDelay * 2, 300000);
      throw error;
    } finally {
      scheduleExpiry();
    }
  }

  function applyBatch(batch, records) {
    for (const snapshot of batch) {
      const state = states.get(snapshot.row);
      if (!state || state.token !== snapshot.token || state.version !== snapshot.version || state.id !== snapshot.id) continue;
      const record = records.get(state.id);
      const active = Boolean(record && record.expiresAt > Date.now());
      if (active) snapshot.row.dataset.lsbFilterHidden = 'true';
      else delete snapshot.row.dataset.lsbFilterHidden;
      states.set(snapshot.row, { ...state, expiresAt: active ? record.expiresAt : null });
    }
  }

  function scheduleExpiry() {
    clearTimeout(expiryTimer);
    const expirations = [...states.values()].map(state => state.expiresAt).filter(Number.isFinite);
    if (!expirations.length) return;
    const delay = Math.min(Math.max(0, Math.min(...expirations) - Date.now()) + 25, 2147483647);
    expiryTimer = setTimeout(() => {
      void refreshAll().catch(error => showNotice(`到期恢复检查失败：${error.message}`));
    }, delay);
  }

  async function refreshAll() {
    await lookup([...states.keys()]);
  }

  const observer = new MutationObserver(mutations => {
    let removed = false;
    for (const mutation of mutations) {
      if (mutation.type === 'attributes') {
        const row = mutation.target.closest(ROW);
        if (row) register(row);
      } else {
        const row = mutation.target.closest?.(ROW);
        if (row) register(row);
        mutation.addedNodes.forEach(collect);
        removed ||= mutation.removedNodes.length > 0;
      }
    }
    if (removed) prune();
  });
  observer.observe(document, { childList: true, subtree: true, attributes: true, attributeFilter: ['href'] });
  collect(document);
  chrome.runtime.onMessage.addListener(message => {
    if (message?.channel === CHANNEL && message.action === 'CHANGED') {
      void refreshAll().catch(error => showNotice(`同步恢复失败：${error.message}`));
    }
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      void refreshAll().catch(error => showNotice(`刷新隐藏状态失败：${error.message}`));
    }
  });
  window.addEventListener('pageshow', event => {
    if (event.persisted) void refreshAll().catch(error => showNotice(error.message));
  });
})();
