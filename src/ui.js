export async function callApi(api, action, payload = {}) {
  const response = await api.runtime.sendMessage({ channel: 'linux-sb-post-filter', action, ...payload });
  if (!response?.ok) throw new Error(response?.error || '扩展后台没有响应，请重新打开扩展后重试');
  return response.data;
}

export function showStatus(document, message, error = false) {
  const status = document.querySelector('#status');
  status.textContent = message;
  status.dataset.error = String(error);
}

export function formatTime(timestamp) {
  return new Intl.DateTimeFormat('zh-CN', {
    month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false
  }).format(new Date(timestamp));
}
