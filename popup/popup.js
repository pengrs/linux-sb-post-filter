/* 弹窗逻辑：换肤开关（chrome.storage.local）+ 帖子收纳（runtime 消息） */
const state = { skin: "v1", fx: "on" };

function render() {
  document.querySelectorAll("[data-skin]").forEach((el) => {
    el.classList.toggle("active", el.dataset.skin === state.skin);
  });
  document.getElementById("fx").checked = state.fx === "on";
}

chrome.storage.local.get(["skin", "fx"]).then((s) => {
  state.skin = s.skin || "v1";
  state.fx = s.fx === undefined ? "on" : s.fx;
  render();
});

document.querySelectorAll("[data-skin]").forEach((el) => {
  el.addEventListener("click", () => {
    state.skin = el.dataset.skin;
    chrome.storage.local.set({ skin: state.skin });
    render();
  });
});

document.getElementById("fx").addEventListener("change", (e) => {
  state.fx = e.target.checked ? "on" : "off";
  chrome.storage.local.set({ fx: state.fx });
});

/* ================= 帖子收纳 ================= */
const CHANNEL = "linux-sb-post-filter";
const summary = document.getElementById("filter-summary");
const restoreBtn = document.getElementById("filter-restore");

function filterCall(action, payload = {}) {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage({ channel: CHANNEL, action, ...payload }, (res) => {
      if (chrome.runtime.lastError) return reject(new Error(chrome.runtime.lastError.message));
      if (!res?.ok) return reject(new Error(res?.error || "后台连接失败"));
      resolve(res.data);
    });
  });
}

async function filterRefresh() {
  try {
    const data = await filterCall("LIST", { limit: 1 });
    summary.textContent = `已收起 ${data.total} 个帖子 · 保留 ${data.retentionDays} 天`;
    restoreBtn.disabled = data.total === 0;
  } catch (err) {
    summary.textContent = `读取失败：${err.message}`;
  }
}

restoreBtn.addEventListener("click", async () => {
  restoreBtn.disabled = true;
  try {
    await filterCall("RESTORE_ALL");
    summary.textContent = "已全部恢复；若列表未更新请刷新页面";
  } catch (err) {
    summary.textContent = `恢复失败：${err.message}`;
    filterRefresh();
  }
});

document.getElementById("filter-options").addEventListener("click", () => {
  chrome.runtime.openOptionsPage();
});

chrome.runtime.onMessage.addListener((msg) => {
  if (msg?.channel === CHANNEL && msg.action === "CHANGED") filterRefresh();
});
filterRefresh();
