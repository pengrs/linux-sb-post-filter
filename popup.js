import { callApi, showStatus } from './src/ui.js';

export async function initPopup(document, api) {
  const restore = document.querySelector('#restore-all');
  let generation = 0;
  async function refresh() {
    const ticket = ++generation;
    const data = await callApi(api, 'LIST', { limit: 1 });
    if (ticket !== generation) return;
    document.querySelector('#summary').textContent = `已收起 ${data.total} 个帖子`;
    document.querySelector('#retention-value').textContent = String(data.retentionDays);
    restore.disabled = data.total === 0;
  }
  restore.addEventListener('click', async () => {
    restore.disabled = true;
    let restored = false;
    try {
      await callApi(api, 'RESTORE_ALL');
      restored = true;
      await refresh();
      showStatus(document, '已清空全部隐藏记录；若列表未更新，请刷新页面。');
    } catch (error) {
      restore.disabled = restored;
      showStatus(document, restored ? `已恢复全部帖子，但状态读取失败，请刷新页面：${error.message}` : `恢复失败：${error.message}`, true);
    }
  });
  document.querySelector('#open-options').addEventListener('click', async () => {
    try { await api.runtime.openOptionsPage(); }
    catch (error) { showStatus(document, `打开设置失败：${error.message}`, true); }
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
  void initPopup(document, chrome);
}
