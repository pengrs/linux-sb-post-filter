/**
 * 烧饼社区换肤引擎 · 内容脚本 v1.1
 * 1. document_start 立即上皮肤（无闪屏），storage 异步校正
 * 2. 免刷新切肤 / fx 总开关
 * 3. 特殊帖标注：红包(.red-packet-title-status)、抽奖/发卡/优选(.node-topic-tag 文本)
 * 4. 注入底部状态栏（时钟 + 皮肤标识 + 光标闪烁）
 * 5. 性能：MutationObserver 200ms 尾沿去抖，扫描逻辑轻量
 */
(() => {
  const root = document.documentElement;

  /* ---- 1. 默认皮肤先行 ---- */
  root.dataset.lsbSkin = "v1";

  const applySkin = (skin) => {
    /* v1.1 移除 V3，历史存储值回退 V1。
       v1.4.1 修复：存储值为 "off"，但 CSS / effects.js 均按 "none" 判断关闭换肤，
       值不匹配导致关闭换肤后粒子画布仍然显示并持续绘制。统一输出 "none"。 */
    const valid = (skin === "v2" || skin === "off") ? skin : "v1";
    root.dataset.lsbSkin = valid === "off" ? "none" : valid;
    refreshFx();
  };
  const applyFx = (fx) => {
    root.classList.toggle("fx-off", fx !== "on");
    refreshFx();
  };
  const refreshFx = () => {
    const skin = root.dataset.lsbSkin;
    /* v1.8.5：底部状态栏已按用户反馈移除 */
    if (window.__lsbApplyFx) window.__lsbApplyFx(skin, !root.classList.contains("fx-off"));
    /* v1.8.7：关闭换肤 = 彻底还原站点原生，清扫一切注入痕迹 */
    if (skin === "none") { restoreNative(); return; }
    if (window.__lsbAsciiify) window.__lsbAsciiify();
    applyUrFx();
  };

  /* ---- v1.8.7 关闭换肤大清扫 ----
     依次还原：UR 称号装饰 / ASCII 可用率条 / 标签 --lsb-h 色相变量 /
     特殊帖标注 / UR keyframes 注入样式，恢复站点原生 DOM。 */
  const restoreNative = () => {
    cleanupUr();
    document.querySelectorAll(".lsb-ascii").forEach((sp) => {
      const host = sp.closest(".resource_vote-rate");
      if (host && host.dataset.lsbOrigHtml !== undefined) {
        host.innerHTML = host.dataset.lsbOrigHtml;
        delete host.dataset.lsbOrigHtml;
      }
    });
    document.querySelectorAll("[data-lsb-h]").forEach((a) => {
      a.style.removeProperty("--lsb-h");
      delete a.dataset.lsbH;
    });
    document.querySelectorAll("[data-lsb-special]").forEach((el) => { delete el.dataset.lsbSpecial; });
    document.querySelectorAll("[data-lsb-done]").forEach((el) => { delete el.dataset.lsbDone; });
    const fxStyle = document.getElementById("lsb-ur-fx");
    if (fxStyle) fxStyle.remove();
    urFxInjected = false;
  };

  /* ---- 2.5 UR 称号流光特效（四枚 UR 专属，其他称号不动）----
     站点样式表对徽章本体的 border/background 声明在层叠序上压过扩展注入
     样式表，故走 inline !important（实验验证必胜）；keyframes 与 @property
     无层叠冲突，用 <style> 动态注入一次。颜色全部跟随站点 --gacha-* 变量。
     v1.8.8：命中标记统一改为皮肤注入的 data-lsb-ur（不再依赖站点
     .gacha-title-ur 类——右上角用户区徽章没有该类导致展示不一致）。 */
  const UR_BADGE_SEL =
    ".gacha-title-badge, .gacha-title-post-badge, [class*='gacha-title'][class*='badge']";
  const UR_BG =
    "linear-gradient(var(--gacha-bg), var(--gacha-bg)) padding-box, " +
    "conic-gradient(from var(--lsb-ur-a, 0deg), var(--gacha-border) 0deg, " +
    "var(--gacha-color, #ffb000) 70deg, var(--gacha-border) 150deg, " +
    "var(--lsb-ur-accent, rgba(255, 176, 0, .35)) 230deg, var(--gacha-border) 300deg, " +
    "var(--gacha-border) 360deg) border-box";
  let urFxInjected = false;
  const ensureUrKeyframes = () => {
    if (urFxInjected || document.getElementById("lsb-ur-fx")) { urFxInjected = true; return; }
    urFxInjected = true;
    const st = document.createElement("style");
    st.id = "lsb-ur-fx";
    st.textContent =
      "@property --lsb-ur-a { syntax: '<angle>'; inherits: false; initial-value: 0deg; } " +
      "@keyframes lsbUrSpin { to { --lsb-ur-a: 360deg; } } " +
      "@keyframes lsbUrGlow { 0%, 100% { box-shadow: 0 0 4px var(--gacha-shadow); } 50% { box-shadow: 0 0 11px var(--gacha-shadow); } }";
    (document.head || document.documentElement).appendChild(st);
  };
  /* v1.9.10：位图化诱因逐层扫除。
     站点常在帖子列表卡片上挂 transform 缩放 / filter / will-change，
     徽章子树一旦被提升为合成层，就按低分辨率栅格化再拉伸 → 整枚发糊。
     不猜类名：从每枚 UR 徽章向上最多 6 层，逐层就地清除。
     - filter / backdrop-filter / will-change：无脑清（对站点布局零影响）
     - transform：仅当矩阵含缩放（a/d ≠ 1）时清，纯位移(preserve)不动 */
  const sweepRasterTriggers = (b) => {
    let el = b;
    for (let i = 0; i <= 6 && el && el !== document.body; i++) {
      const cs = getComputedStyle(el);
      if (cs.filter && cs.filter !== "none") {
        el.style.setProperty("filter", "none", "important");
      }
      if (cs.backdropFilter && cs.backdropFilter !== "none") {
        el.style.setProperty("backdrop-filter", "none", "important");
      }
      if (cs.willChange && cs.willChange !== "auto") {
        el.style.setProperty("will-change", "auto", "important");
      }
      if (cs.transform && cs.transform !== "none") {
        const m = cs.transform.match(/matrix\(([^)]+)\)/);
        if (m) {
          const v = m[1].split(",").map(parseFloat);
          if (Math.abs(v[0] - 1) > 0.01 || Math.abs(v[3] - 1) > 0.01) {
            el.style.setProperty("transform", "none", "important");
          }
        } else {
          /* matrix3d：解析前 4 个值（含 X/Y 缩放） */
          const m3 = cs.transform.match(/matrix3d\(([^)]+)\)/);
          if (m3) {
            const v = m3[1].split(",").map(parseFloat);
            if (Math.abs(v[0] - 1) > 0.01 || Math.abs(v[5] - 1) > 0.01) {
              el.style.setProperty("transform", "none", "important");
            }
          }
        }
      }
      el = el.parentElement;
    }
  };
  const applyUrFx = () => {
    const fxOn = !root.classList.contains("fx-off") && !matchMedia("(prefers-reduced-motion: reduce)").matches;
    /* v1.8.5：UR 称号特效仅 v2 皮肤生效；v1 / 关闭换肤 = 站点原版，
       并回滚已注入的图标与 inline 样式 */
    if (root.dataset.lsbSkin === "v2") {
      if (fxOn) ensureUrKeyframes();
      applyUrIcons();
      document.querySelectorAll(UR_BADGE_SEL).forEach((b) => {
        /* v1.8.8：只处理皮肤确认过命中的 UR（data-lsb-ur 由 applyUrIcons 设置） */
        if (!b.dataset.lsbUr) return;
        /* v1.9.0：调色板内联直写，压过站点同名变量定义 */
        applyUrPalette(b, b.dataset.lsbUr);
        b.style.setProperty("border", "1.5px solid transparent", "important");
        b.style.setProperty("border-radius", "999px", "important");
        b.style.setProperty("padding", "2px 11px 2px 4px", "important");
        b.style.setProperty("background", UR_BG, "important");
        b.style.setProperty("color", "var(--gacha-color)", "important");
        /* v1.9.8：徽章本体停止一切动画——自定义属性动画会把整枚徽章（含文字）
           提升为独立合成层，名片弹层缩放时按原始分辨率栅格化再拉伸 → 文字模糊。
           动效全部由伪元素（粒子环/光带）与图标承担，文字所在层保持静态。 */
        b.style.setProperty("animation", "none", "important");
        /* 防御：will-change/filter/backdrop-filter 都会把徽章栅格化成位图，
           帖子列表等被缩放的容器里会整枚发糊（文字一起糊）。全部掐掉。 */
        b.style.setProperty("will-change", "auto", "important");
        b.style.setProperty("filter", "none", "important");
        b.style.setProperty("backdrop-filter", "none", "important");
        /* v1.9.10：再向上扫站点祖先容器的位图化诱因 */
        sweepRasterTriggers(b);
        const icon = b.querySelector(".gacha-title-icon");
        /* v1.8：已注入生图徽章的图标交给皮肤 CSS 接管，不再套封蜡圆章 inline 样式 */
        if (icon && !icon.dataset.lsbIconed) {
          icon.style.setProperty("display", "inline-flex", "important");
          icon.style.setProperty("align-items", "center", "important");
          icon.style.setProperty("justify-content", "center", "important");
          icon.style.setProperty("width", "20px", "important");
          icon.style.setProperty("height", "20px", "important");
          icon.style.setProperty("flex-shrink", "0", "important");
          icon.style.setProperty("border-radius", "50%", "important");
          icon.style.setProperty("font-size", "12px", "important");
          icon.style.setProperty("line-height", "1", "important");
          icon.style.setProperty("background", "var(--gacha-serial-bg, rgba(255, 255, 255, .74))", "important");
          icon.style.setProperty("border", "1.5px solid var(--gacha-border)", "important");
        }
      });
    } else {
      cleanupUr();
    }
  };

  /* ---- 2.6 UR 称号生图徽章（v1.8，仅四枚 UR）----
     按称号名注入 data-lsb-ur（皮肤 CSS 逐称号配色），
     并把站点自带 .gacha-title-icon 的文字图标替换为生图徽章。 */
  /* v1.9.12：精确匹配。旧逻辑 name.includes("富可敌国") 会把普通「富可敌国」
     也命中成 UR「真·富可敌国」→ 混淆。UR 名用锚定正则（含间隔号变体），
     回退匹配也要求「真」前缀，普通称号一律原版展示 */
  const UR_ICONS = [
    { slug: "no-lottery",     icon: "badges/no-lottery.svg",     re: /^非必要不抽奖$/,          any: /非必要不抽奖/ },
    { slug: "order-breaker",  icon: "badges/order-breaker.svg",  re: /^秩序破坏神$/,            any: /秩序破坏神/ },
    { slug: "rich-nation",    icon: "badges/rich-nation.svg",    re: /^真[·・•]富可敌国$/,      any: /真[·・•]富可敌国/ },
    { slug: "order-guardian", icon: "badges/order-guardian.svg", re: /^秩序守护神$/,            any: /秩序守护神/ },
  ];
  /* v1.9.0：调色板内联直写。站点会在徽章上内联定义自己的 --gacha-* 变量，
     样式表覆盖打不过内联定义 → 用户看到的一直是站点红色系。
     这里以 inline !important 直写全部变量 + 最终字色，彻底压过站点。 */
  const UR_PALETTES = {
    "no-lottery": {
      "--gacha-bg": "#f3ecff", "--gacha-bg-hover": "#ece1ff", "--gacha-border": "#8b5cf6",
      "--gacha-color": "#1f0e2e", "--gacha-shadow": "rgba(139,92,246,.5)",
      "--gacha-serial-bg": "rgba(139,92,246,.16)", "--lsb-ur-accent": "rgba(196,132,252,.6)",
      "--lsb-ur-glow": "rgba(139,92,246,.85)", "--lsb-ur-ring": "#a675f8",
      "--lsb-ur-ring-soft": "rgba(139,92,246,.4)",
    },
    "order-breaker": {
      "--gacha-bg": "#191114", "--gacha-bg-hover": "#221820", "--gacha-border": "#d43a2a",
      "--gacha-color": "#ffd7cf", "--gacha-shadow": "rgba(212,58,42,.55)",
      "--gacha-serial-bg": "rgba(255,255,255,.08)", "--lsb-ur-accent": "rgba(255,90,60,.65)",
      "--lsb-ur-glow": "rgba(255,84,56,.9)", "--lsb-ur-ring": "#ff5a3c",
      "--lsb-ur-ring-soft": "rgba(212,58,42,.45)",
    },
    "rich-nation": {
      "--gacha-bg": "#ffe3dd", "--gacha-bg-hover": "#ffd7cf", "--gacha-border": "#c82320",
      "--gacha-color": "#1f0e0c", "--gacha-shadow": "rgba(200,35,32,.55)",
      "--gacha-serial-bg": "rgba(200,35,32,.14)", "--lsb-ur-accent": "rgba(255,196,64,.8)",
      "--lsb-ur-glow": "rgba(200,35,32,.85)", "--lsb-ur-ring": "#ffb44d",
      "--lsb-ur-ring-soft": "rgba(200,35,32,.4)",
    },
    "order-guardian": {
      "--gacha-bg": "#e1f6ea", "--gacha-bg-hover": "#d2f0de", "--gacha-border": "#1f9e5e",
      "--gacha-color": "#0b2417", "--gacha-shadow": "rgba(31,158,94,.5)",
      "--gacha-serial-bg": "rgba(31,158,94,.16)", "--lsb-ur-accent": "rgba(110,231,168,.75)",
      "--lsb-ur-glow": "rgba(31,158,94,.85)", "--lsb-ur-ring": "#55e39a",
      "--lsb-ur-ring-soft": "rgba(31,158,94,.4)",
    },
  };
  const applyUrPalette = (b, slug) => {
    const pal = UR_PALETTES[slug];
    if (!pal) return;
    for (const [k, v] of Object.entries(pal)) b.style.setProperty(k, v, "important");
    /* 字色直接写死最终值，不经过 var —— 站点同名变量再多也影响不到。
       v1.9.3：name/rarity 也直接写最终色（inherit 在站点对子元素
       直接指定 color!important 时会输），彻底杜绝红字残留 */
    b.style.setProperty("color", pal["--gacha-color"], "important");
    const paint = (sel) => {
      const el = b.querySelector(sel);
      if (!el) return;
      el.style.setProperty("color", pal["--gacha-color"], "important");
      el.style.setProperty("background", "transparent", "important");
      el.style.setProperty("border-color", "transparent", "important");
      el.style.setProperty("box-shadow", "none", "important");
    };
    paint(".gacha-title-name");
    paint(".gacha-title-rarity");
    /* 编号章保留专属淡底 */
    b.querySelector(".gacha-title-rarity")
      ?.style.setProperty("background", "var(--gacha-serial-bg, transparent)", "important");
  };
  const applyUrIcons = () => {
    document.querySelectorAll(UR_BADGE_SEL).forEach((b) => {
      const name = (b.querySelector(".gacha-title-name")?.textContent || "").trim();
      const hit = UR_ICONS.find((m) => m.re.test(name))
        || UR_ICONS.find((m) => m.any.test(b.textContent || ""));
      if (!hit) {
        /* v1.9.12：曾被误标（如普通富可敌国）但现已不命中的徽章，就地球化回滚 */
        if (b.dataset.lsbUr !== undefined || b.querySelector(".lsb-ur-decor, .gacha-title-icon img")) {
          cleanupUrBadge(b);
        }
        return;
      }
      b.dataset.lsbUr = hit.slug;
      /* v1.9.3：调色板与命中原子化同步——图标出现的瞬间配色必须同步落地，
         不留"图标已注入但配色还没写"的时序缝隙 */
      applyUrPalette(b, hit.slug);
      /* v1.8.8：右上角等位置可能没有图标元素，补一个保证与帖子内一致 */
      let icon = b.querySelector(".gacha-title-icon");
      if (!icon) {
        icon = document.createElement("span");
        icon.className = "gacha-title-icon";
        b.prepend(icon);
      }
      /* v1.8.4：逐称号专属动态（闪电已按用户反馈移除）。
         其余三枚注入 decor 载体 span，样式与动画全在皮肤 CSS，
         均限定在边框/边缘带，不遮文字。 */
      if (hit.slug !== "order-breaker" && !b.querySelector(".lsb-ur-decor")) {
        const decor = document.createElement("span");
        decor.className = "lsb-ur-decor lsb-ur-decor--" + hit.slug;
        decor.setAttribute("aria-hidden", "true");
        b.appendChild(decor);
      }
      if (icon && !icon.dataset.lsbIconed) {
        icon.dataset.lsbOrig = icon.innerHTML; /* v1.8.5：留底，v1/关闭换肤时还原原版 */
        icon.dataset.lsbIconed = "1";
        const img = document.createElement("img");
        img.src = chrome.runtime.getURL(hit.icon);
        img.alt = "";
        img.draggable = false;
        icon.textContent = "";
        icon.appendChild(img);
      }
    });
  };

  /* v1.8.5：v1 / 关闭换肤时回滚 UR 装饰，恢复站点原版称号 */
  const UR_INLINE_PROPS = [
    "border", "border-radius", "padding", "background", "animation", "color",
    "--gacha-bg", "--gacha-bg-hover", "--gacha-border", "--gacha-color", "--gacha-shadow",
    "--gacha-serial-bg", "--lsb-ur-accent", "--lsb-ur-glow", "--lsb-ur-ring", "--lsb-ur-ring-soft",
  ];
  /* v1.9.12：拆出单枚回滚，供"陈旧误标"清理与全局清理共用 */
  const cleanupUrBadge = (b) => {
    if (b.dataset.lsbUr !== undefined) delete b.dataset.lsbUr;
    UR_INLINE_PROPS.forEach((p) => b.style.removeProperty(p));
    b.querySelector(".gacha-title-name")?.style.removeProperty("color");
    b.querySelector(".gacha-title-rarity")?.style.removeProperty("color");
    const decor = b.querySelector(".lsb-ur-decor");
    if (decor) decor.remove();
    const icon = b.querySelector(".gacha-title-icon");
    if (icon && icon.dataset.lsbIconed) {
      delete icon.dataset.lsbIconed;
      if (icon.dataset.lsbOrig !== undefined) {
        icon.innerHTML = icon.dataset.lsbOrig;
        delete icon.dataset.lsbOrig;
      }
    }
  };
  const cleanupUr = () => {
    document.querySelectorAll(UR_BADGE_SEL).forEach((b) => {
      const isUr = b.dataset.lsbUr !== undefined || b.querySelector(".lsb-ur-decor, .gacha-title-icon img, [data-lsb-iconed]");
      if (!isUr) return;
      cleanupUrBadge(b);
    });
  };

  chrome.storage.local.get(["skin", "fx"]).then(({ skin, fx }) => {
    applySkin(skin || "v1");
    applyFx(fx === undefined ? "on" : fx);
  }).catch(() => { /* 保持默认 */ });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local") return;
    if (changes.skin) applySkin(changes.skin.newValue);
    if (changes.fx) applyFx(changes.fx.newValue);
  });

  /* ---- 2. 特殊帖标注 ---- */
  const TAG_RULES = [
    ["lottery", /抽奖|彩票|开奖/],
    ["card", /发卡|卡密/],
    ["prime", /优选|精华/],
  ];
  const markSpecial = () => {
    document.querySelectorAll("li.post-item:not([data-lsb-done])").forEach((row) => {
      row.dataset.lsbDone = "1";
      if (row.querySelector(".red-packet-title-status")) {
        row.dataset.lsbSpecial = "redpacket";
        return;
      }
      for (const t of row.querySelectorAll(".node-topic-tag, [class*='topic-tag']")) {
        const hit = TAG_RULES.find(([, re]) => re.test((t.textContent || "").trim()));
        if (hit) { row.dataset.lsbSpecial = hit[0]; return; }
      }
    });
    /* 帖子标签：12 色固定盘（确定性映射，同一标签永远同色）。
       注意：称号是 .gacha-title-badge（站点自带每称号专属配色变量），
       由皮肤 CSS 直接升级视觉，不在此处理。 */
    const PALETTE = [0, 25, 55, 90, 130, 160, 190, 215, 245, 275, 305, 335];
    document.querySelectorAll(
      ".node-list-tags a:not([data-lsb-h]), .node-topic-tags a:not([data-lsb-h]), .node-topic-tag:not([data-lsb-h])"
    ).forEach((a) => {
      let h = 0;
      const txt = (a.textContent || "").trim();
      for (const ch of txt) h = (h * 31 + ch.codePointAt(0)) % 997;
      a.style.setProperty("--lsb-h", PALETTE[h % PALETTE.length]);
      a.dataset.lsbH = "1";
    });
    if (window.__lsbAsciiify) window.__lsbAsciiify();
  };

  /* 200ms 尾沿去抖（比 rAF 逐帧更省） */
  let timer = 0;
  const schedule = () => {
    if (timer) return;
    timer = setTimeout(() => {
      timer = 0;
      /* v1.8.7：关闭换肤时不再打标，持续清扫注入痕迹（SPA 动态节点兜底） */
      if (root.dataset.lsbSkin === "none") { restoreNative(); return; }
      markSpecial();
      applyUrFx();
    }, 200);
  };
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", schedule);
  } else {
    schedule();
  }
  new MutationObserver(schedule).observe(document.documentElement, {
    childList: true, subtree: true,
  });

  /* v1.8.5：底部状态栏（时钟 / SKIN 标识 / “人人都有饼吃”）已整体移除。
     若检测到历史版本残留的状态栏节点，自动清理。 */
  const sweepStatusbar = () => {
    const legacy = document.querySelector(".lsb-statusbar");
    if (legacy) legacy.remove();
  };
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", sweepStatusbar);
  } else {
    sweepStatusbar();
  }
})();
