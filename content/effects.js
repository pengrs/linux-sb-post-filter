/**
 * 烧饼社区换肤引擎 · 动态特效层 v1.1
 * - 每皮肤一套 Canvas 粒子（V1 磷光代码雨 / V2 芝麻粒漂浮）
 * - 性能守则：粒子 ≤ 46 个、rAF 驱动、页面隐藏即暂停、
 *   fx-off 或 prefers-reduced-motion 时不启动
 * - V1 专属：可用率徽章转 ASCII 进度条
 */
(() => {
  const root = document.documentElement;
  const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;

  /* ================= ASCII 可用率条（仅 V1） ================= */
  const asciiify = () => {
    document.querySelectorAll(".resource_vote-rate:not([data-lsb-ascii])").forEach((el) => {
      el.dataset.lsbAscii = "1";
      const m = (el.textContent || "").match(/([\d.]+)\s*%/);
      if (!m) return;
      /* v1.8.7：留底站点原文，关闭换肤时可完整还原 */
      el.dataset.lsbOrigHtml = el.innerHTML;
      const pct = Math.min(100, Math.max(0, parseFloat(m[1])));
      const filled = Math.round(pct / 10);
      const bar = "█".repeat(filled) + "░".repeat(10 - filled);
      const span = document.createElement("span");
      span.className = "lsb-ascii" + (pct < 80 ? " is-low" : "");
      span.textContent = `[${bar}] ${m[1]}% 可用`;
      el.textContent = "";
      el.appendChild(span);
    });
  };

  /* ================= Canvas 粒子 ================= */
  let canvas = null, ctx = null, rafId = 0, particles = [], skinNow = "v1", running = false;
  let resizeBound = false, visibilityBound = false;
  const COLORS = {
    v1: ["rgba(74,250,123,", "rgba(255,176,0,"],   /* 磷光绿 / 琥珀 */
    v2: ["rgba(201,138,45,", "rgba(249,115,22,"],  /* 芝麻金 / 烤橙 */
  };
  const MAX = 46;

  function makeParticle(w, h, initial) {
    const skin = skinNow;
    if (skin === "v2") {
      /* 芝麻粒：缓慢上浮的圆点 */
      const r = 1.2 + Math.random() * 2.2;
      return {
        x: Math.random() * w,
        y: initial ? Math.random() * h : h + r * 2,
        vx: (Math.random() - .5) * .18,
        vy: -(.12 + Math.random() * .3),
        r,
        a: .18 + Math.random() * .3,
        c: COLORS.v2[Math.random() < .7 ? 0 : 1],
        shape: "dot",
      };
    }
    /* V1 代码雨：竖落的字符流 */
    return {
      x: Math.random() * w,
      y: initial ? Math.random() * h : -20,
      vy: .4 + Math.random() * 1.1,
      len: 6 + (Math.random() * 8 | 0),
      a: .12 + Math.random() * .22,
      c: COLORS.v1[Math.random() < .82 ? 0 : 1],
      ch: "01$#%/·"[Math.random() * 7 | 0],
      shape: "rain",
    };
  }

  function resize() {
    if (!canvas) return;
    canvas.width = innerWidth;
    canvas.height = innerHeight;
  }

  /* 页面隐藏即停，省电省 CPU；恢复前校验开关状态，防止关闭特效/换肤后粒子复活 */
  function bindGlobalListeners() {
    if (!resizeBound) {
      resizeBound = true;
      addEventListener("resize", resize, { passive: true });
    }
    if (!visibilityBound) {
      visibilityBound = true;
      document.addEventListener("visibilitychange", () => {
        if (document.hidden) { cancelAnimationFrame(rafId); rafId = 0; }
        else if (running && !root.classList.contains("fx-off") && root.dataset.lsbSkin !== "none") tick();
      });
    }
  }

  function tick() {
    if (!ctx || !running) { rafId = 0; return; }
    const w = canvas.width, h = canvas.height;
    ctx.clearRect(0, 0, w, h);
    for (const p of particles) {
      p.x += (p.vx || 0);
      p.y += p.vy;
      if (p.shape === "dot") {
        if (p.y < -4) { Object.assign(p, makeParticle(w, h, false)); }
        ctx.globalAlpha = p.a;
        ctx.fillStyle = p.c + "1)";
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.r, 0, 6.2832);
        ctx.fill();
      } else {
        if (p.y > h + 24) { Object.assign(p, makeParticle(w, h, false)); }
        ctx.globalAlpha = p.a;
        ctx.fillStyle = p.c + "1)";
        ctx.font = "10px Consolas, monospace";
        for (let i = 0; i < p.len; i++) {
          const yy = p.y - i * 9;
          if (yy < 0) break;
          /* 越靠头部越亮 */
          ctx.globalAlpha = p.a * (1 - i / p.len);
          ctx.fillText(i === 0 ? p.ch : (i % 3 ? "0" : "1"), p.x, yy);
        }
      }
    }
    ctx.globalAlpha = 1;
    rafId = requestAnimationFrame(tick);
  }

  function startFx() {
    if (reduced || root.classList.contains("fx-off") || root.dataset.lsbSkin === "none") return;
    if (!canvas) {
      canvas = document.createElement("canvas");
      canvas.className = "lsb-fx-canvas";
      canvas.setAttribute("aria-hidden", "true");
      bindGlobalListeners();
      /* v1.9.1 修复：running 必须在 boot() 之前置位——body 已就绪时 boot 同步执行，
         旧顺序下 running 仍为 false，boot 提前 return，画布永不注入 */
      running = true;
      document.body ? boot() : document.addEventListener("DOMContentLoaded", boot);
      function boot() {
        /* 特效可能在 boot 前又被关闭（fx-off / skin=none），此时放弃注入，防止画布残留 */
        if (!running || !canvas) return;
        if (!canvas.isConnected) document.body.appendChild(canvas);
        ctx = canvas.getContext("2d");
        resize();
        /* 修复：document_start 阶段启动时 ctx 尚为 null，首帧直接 return 后动画永不启动；
           boot 完成后此处补启动一次 */
        if (!rafId && !document.hidden) tick();
      }
    }
    const w = innerWidth, h = innerHeight;
    particles = Array.from({ length: MAX }, () => makeParticle(w, h, true));
    if (ctx && !rafId && !document.hidden) tick();
  }

  function stopFx() {
    running = false;
    cancelAnimationFrame(rafId); rafId = 0;
    particles = [];
    /* 彻底移除画布并释放 ctx：任何时序下关闭特效都不再残留粒子层 */
    canvas?.remove();
    canvas = null;
    ctx = null;
  }

  /* ---- 皮肤/开关变化入口（skin.js 调用） ---- */
  window.__lsbApplyFx = (skin, fxOn) => {
    skinNow = skin === "v2" ? "v2" : "v1";
    if (skin === "none" || !fxOn || reduced) { stopFx(); return; }
    startFx();
  };

  /* ---- 对外暴露 ASCII 处理，供 skin.js 在扫描后调用 ---- */
  window.__lsbAsciiify = () => {
    if (root.dataset.lsbSkin === "v1" && !root.classList.contains("fx-off")) asciiify();
  };
})();
