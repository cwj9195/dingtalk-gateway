/**
 * 零外部 CDN 的钉钉消息中心（HTML + CSS + Vanilla JS 内联模板）。
 * 通过同源 Cookie 鉴权的 /api/* 与 /api/events（SSE）与本地 127.0.0.1 回环网关实时通信。
 * 所有用户与钉钉外部文本均经严格 HTML 转义后再渲染，杜绝 XSS 注入。
 */

import { consoleViewsCss, consoleViewsHtml, consoleViewsScript, settingsOpsHtml } from './console-views'
import { managementCss, managementHtml, managementScript } from './management'
import { GITHUB_REPO_URL } from './protocol'

/**
 * 生成自包含的钉钉消息中心 HTML 文档。
 *
 * @returns 完整 HTML5 字符串（零外部资源引用）。
 */
export function renderWebConsoleHtml(): string {
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>钉钉网关</title>
<style>
  :root {
    color-scheme: light;
    --bg: #f4f6fa;
    --bg-elev: #fff;
    --bg-panel: #f1f4f8;
    --bg-hover: #e9eff6;
    --border: #dfe5ed;
    --text: #19243a;
    --muted: #57677d;
    --accent: #245bd5;
    --accent-hover: #1d4ed8;
    --accent-soft: #e7efff;
    --accent-ink: #1d51be;
    --success: #08785f;
    --success-soft: #e0f5ed;
    --warning: #965509;
    --warning-soft: #fff1d6;
    --danger: #ba3844;
    --danger-soft: #ffeaee;
    --radius: 10px;
    --font: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", sans-serif;
    --mono: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    /* 流式字号阶梯（参考 yetone/magpie：随窗口宽度平滑缩放，窄屏紧凑不挤爆、宽屏阅读舒适）。 */
    --fs-xs: clamp(10.5px, 0.35vw + 8px, 13px);
    --fs-sm: clamp(11.5px, 0.4vw + 8.5px, 14px);
    --fs-base: clamp(12px, 0.45vw + 9px, 15.5px);
    --fs-md: clamp(13.5px, 0.5vw + 10px, 17px);
    --fs-lg: clamp(15px, 0.65vw + 11px, 21px);
  }
  :root[data-accent="teal"] { --accent: #0d7a6d; --accent-hover: #0a6359; --accent-soft: #e0f4f1; --accent-ink: #0b5e54; }
  :root[data-accent="indigo"] { --accent: #4f46e5; --accent-hover: #4338ca; --accent-soft: #ecebfe; --accent-ink: #3e37c2; }
  :root[data-accent="amber"] { --accent: #b45309; --accent-hover: #92400e; --accent-soft: #fef3dc; --accent-ink: #92400e; }
  :root[data-accent="rose"] { --accent: #be185d; --accent-hover: #9d174d; --accent-soft: #fce7f1; --accent-ink: #9d174d; }
  :root[data-accent="slate"] { --accent: #334155; --accent-hover: #1e293b; --accent-soft: #e9eef5; --accent-ink: #1e293b; }
  @media (prefers-color-scheme: dark) {
    :root:not([data-theme="light"]) {
      color-scheme: dark;
      --bg: #111722; --bg-elev: #19212e; --bg-panel: #222e3e; --bg-hover: #28364a;
      --border: #344256; --text: #eef3fb; --muted: #a7b5c9;
      --accent: #3469db; --accent-hover: #4a7be3; --accent-soft: #20375c; --accent-ink: #adcaff;
      --success: #79ddbd; --success-soft: #173d38;
      --warning: #ffd087; --warning-soft: #46351f;
      --danger: #ffa1af; --danger-soft: #462833;
    }
    :root:not([data-theme="light"])[data-accent="teal"] { --accent: #0f8f7f; --accent-hover: #14a694; --accent-soft: #133d3a; --accent-ink: #8ef2e2; }
    :root:not([data-theme="light"])[data-accent="indigo"] { --accent: #6366f1; --accent-hover: #7578f5; --accent-soft: #282a59; --accent-ink: #c7d2fe; }
    :root:not([data-theme="light"])[data-accent="amber"] { --accent: #c96a08; --accent-hover: #df7b14; --accent-soft: #452e16; --accent-ink: #fde68a; }
    :root:not([data-theme="light"])[data-accent="rose"] { --accent: #d4206e; --accent-hover: #e53882; --accent-soft: #4a1d34; --accent-ink: #fbcfe8; }
    :root:not([data-theme="light"])[data-accent="slate"] { --accent: #52647c; --accent-hover: #647791; --accent-soft: #253142; --accent-ink: #cbd5e1; }
  }
  :root[data-theme="dark"] {
    color-scheme: dark;
    --bg: #111722; --bg-elev: #19212e; --bg-panel: #222e3e; --bg-hover: #28364a;
    --border: #344256; --text: #eef3fb; --muted: #a7b5c9;
    --accent: #3469db; --accent-hover: #4a7be3; --accent-soft: #20375c; --accent-ink: #adcaff;
    --success: #79ddbd; --success-soft: #173d38;
    --warning: #ffd087; --warning-soft: #46351f;
    --danger: #ffa1af; --danger-soft: #462833;
  }
  :root[data-theme="dark"][data-accent="teal"] { --accent: #0f8f7f; --accent-hover: #14a694; --accent-soft: #133d3a; --accent-ink: #8ef2e2; }
  :root[data-theme="dark"][data-accent="indigo"] { --accent: #6366f1; --accent-hover: #7578f5; --accent-soft: #282a59; --accent-ink: #c7d2fe; }
  :root[data-theme="dark"][data-accent="amber"] { --accent: #c96a08; --accent-hover: #df7b14; --accent-soft: #452e16; --accent-ink: #fde68a; }
  :root[data-theme="dark"][data-accent="rose"] { --accent: #d4206e; --accent-hover: #e53882; --accent-soft: #4a1d34; --accent-ink: #fbcfe8; }
  :root[data-theme="dark"][data-accent="slate"] { --accent: #52647c; --accent-hover: #647791; --accent-soft: #253142; --accent-ink: #cbd5e1; }
  .theme-swatches { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
  .theme-swatch { width: 24px; height: 24px; padding: 0; border-radius: 50%; border: 2px solid transparent; display: inline-flex; align-items: center; justify-content: center; background: var(--swatch-color); transition: transform 0.15s, box-shadow 0.15s; }
  .theme-swatch:hover { transform: scale(1.08); background: var(--swatch-color); }
  .theme-swatch.active { box-shadow: 0 0 0 2px var(--bg-elev), 0 0 0 4px var(--swatch-color); }
  .theme-modes { display: inline-flex; gap: 4px; }
  .theme-modes button.active { background: var(--accent-soft); border-color: var(--accent); color: var(--accent-ink); font-weight: 600; }
  * { box-sizing: border-box; }
  html, body {
    margin: 0; padding: 0; height: 100%;
    background: var(--bg); color: var(--text);
    font-family: var(--font); font-size: var(--fs-base); line-height: 1.5;
    overflow: hidden;
  }
  button, input, select, textarea { font-family: inherit; font-size: var(--fs-base); color: var(--text); }
  button {
    cursor: pointer; border: 1px solid var(--border); background: var(--bg-panel);
    padding: 5px 10px; border-radius: 7px; transition: background 0.15s, border-color 0.15s;
  }
  button:hover:not(:disabled) { background: var(--bg-hover); border-color: var(--border); }
  button:disabled { opacity: 0.45; cursor: not-allowed; }
  button.primary { background: var(--accent); border-color: var(--accent); color: #fff; font-weight: 500; }
  button.primary:hover:not(:disabled) { background: var(--accent-hover); border-color: var(--accent-hover); }
  button.success { background: var(--success-soft); border-color: var(--success); color: var(--success); font-weight: 600; }
  button.success:hover:not(:disabled) { background: #08785f; color: #fff; }
  button.danger { background: var(--danger-soft); border-color: rgba(239, 68, 68, 0.45); color: var(--danger); }
  button.danger:hover:not(:disabled) { background: rgba(239, 68, 68, 0.28); }
  button.ghost { background: transparent; border-color: transparent; color: var(--muted); }
  button.ghost:hover:not(:disabled) { background: var(--bg-hover); color: var(--text); }
  input[type="text"], input[type="password"], input[type="number"], input[type="search"], select, textarea {
    background: var(--bg); border: 1px solid var(--border); border-radius: 7px;
    padding: 6px 9px; outline: none; width: 100%;
  }
  input:focus, select:focus, textarea:focus { border-color: var(--accent); }
  .app { display: flex; flex-direction: column; height: 100vh; overflow: hidden; }
  .app-workspace { flex: 1; min-height: 0; display: flex; flex-direction: row; overflow: hidden; }
  /* 底部状态栏（对齐 Orca 底部细栏：左侧运行态与端口，右侧全局总闸与待审入口）。 */
  .statusbar {
    height: 28px; flex-shrink: 0; padding: 0 12px; background: var(--bg-panel);
    border-top: 1px solid var(--border); display: flex; align-items: center; justify-content: space-between;
    gap: 12px; font-size: var(--fs-xs); color: var(--muted); user-select: none; z-index: 6;
  }
  .statusbar-left, .statusbar-right { display: flex; align-items: center; gap: 10px; min-width: 0; }
  .statusbar-sep { opacity: 0.4; }
  .statusbar-btn {
    border: 0; background: transparent; color: var(--muted); padding: 1px 6px; border-radius: 5px;
    font-size: var(--fs-xs); display: inline-flex; align-items: center; gap: 5px; white-space: nowrap;
  }
  .statusbar-btn:hover { background: var(--bg-hover); color: var(--text); }
  .statusbar-btn.accent { color: var(--accent-ink); font-weight: 600; }
  .statusbar-mono { font-family: var(--mono); }
  .statusbar .toggle-pill { gap: 5px; font-size: var(--fs-xs); color: var(--muted); }
  .statusbar .toggle-pill:hover { color: var(--text); }
  .statusbar .toggle-pill input { width: 24px; height: 14px; padding: 2px; }
  .statusbar .toggle-pill input::after { width: 10px; height: 10px; }
  .statusbar .toggle-pill input:checked::after { transform: translateX(10px); }
  .statusbar .dot { margin-left: 0; width: 6px; height: 6px; }
  .statusbar #transportBadge { font-size: 11.5px; }
  .statusbar #sseBadge { padding: 1px 6px; font-size: 11px; border-radius: 4px; }
  /* Magpie 风格双模式自适应壳子：宽屏为 216px 柔和灰底树状侧栏，窄屏或手动折叠自动切换为顶栏居中导航 + 胶囊子导航。 */
  .mp-sidebar {
    width: 216px; flex-shrink: 0; background: var(--bg-panel); border-right: 1px solid var(--border);
    display: flex; flex-direction: column; height: 100%; overflow: hidden; z-index: 5;
  }
  .mp-side-head {
    height: 48px; padding: 0 14px; display: flex; align-items: center; gap: 8px; flex-shrink: 0;
  }
  .mp-icon-btn {
    width: 28px; height: 28px; padding: 0; border: 0; border-radius: 7px; background: transparent;
    color: var(--muted); display: inline-flex; align-items: center; justify-content: center;
  }
  .mp-icon-btn:hover { background: var(--bg-hover); color: var(--text); }
  .mp-icon-btn svg { width: 16px; height: 16px; stroke: currentColor; fill: none; stroke-width: 1.75; stroke-linecap: round; stroke-linejoin: round; }
  .mp-side-brand { font-weight: 650; font-size: var(--fs-md); color: var(--text); letter-spacing: -0.01em; }
  .mp-side-scroll { flex: 1; overflow-y: auto; padding: 6px 10px 12px; display: flex; flex-direction: column; gap: 2px; }
  .mp-group-label { font-size: var(--fs-xs); font-weight: 500; color: var(--muted); padding: 10px 10px 4px; }
  .mp-nav-item {
    width: 100%; display: flex; align-items: center; gap: 9px; padding: 7px 10px;
    border: 0; border-radius: 8px; background: transparent; color: var(--text);
    font-size: var(--fs-base); font-weight: 450; text-align: left; transition: background 0.12s, color 0.12s;
  }
  .mp-nav-item:hover { background: var(--bg-hover); }
  .mp-nav-item[aria-pressed="true"] { background: var(--bg-elev); color: var(--accent-ink); font-weight: 600; box-shadow: 0 1px 2px rgba(15, 23, 42, 0.05); }
  .mp-nav-item svg { width: 15px; height: 15px; stroke: currentColor; fill: none; stroke-width: 1.75; stroke-linecap: round; stroke-linejoin: round; flex-shrink: 0; opacity: 0.78; }
  .mp-nav-item[aria-pressed="true"] svg { opacity: 1; color: var(--accent); }
  .mp-nav-count { margin-left: auto; font-size: 11px; color: var(--muted); font-variant-numeric: tabular-nums; }
  .mp-nav-count:empty { display: none; }
  .mp-sub-tree { margin: 2px 0 4px 17px; padding-left: 10px; border-left: 1px solid var(--border); display: flex; flex-direction: column; gap: 2px; }
  .mp-sub-item {
    width: 100%; display: flex; align-items: center; gap: 7px; padding: 5px 9px;
    border: 0; border-radius: 7px; background: transparent; color: var(--muted);
    font-size: var(--fs-sm); text-align: left; transition: background 0.12s, color 0.12s;
  }
  .mp-sub-item:hover { background: var(--bg-hover); color: var(--text); }
  .mp-sub-item[aria-pressed="true"] { background: var(--accent-soft); color: var(--accent-ink); font-weight: 600; }
  .mp-side-foot {
    padding: 8px 10px 10px; border-top: 1px solid var(--border); display: flex; flex-direction: column; gap: 4px; flex-shrink: 0;
  }
  .mp-gw-pill {
    display: flex; align-items: center; gap: 7px; padding: 5px 10px; font-size: 11.5px;
    color: var(--muted); font-family: var(--mono); border-radius: 7px; background: transparent; border: 0; text-align: left;
  }
  .mp-gw-pill:hover { background: var(--bg-hover); color: var(--text); }
  .app-stage { flex: 1; min-width: 0; display: flex; flex-direction: column; height: 100%; overflow: hidden; background: var(--bg); }

  /* 顶部精简状态、面包屑与自适应顶栏导航（48px 高度）。 */
  .topbar, .brand, .topbar-right, .toggle-pill {
    display: flex; align-items: center; flex-wrap: nowrap; gap: 8px;
  }
  .topbar { justify-content: space-between; padding: 0 clamp(6px, 1.5vw, 16px); height: clamp(40px, 4.5vw, 48px); background: var(--bg-elev); border-bottom: 1px solid var(--border); gap: clamp(4px, 1vw, 12px); }
  .brand { font-weight: 500; font-size: var(--fs-base); color: var(--muted); min-width: 0; overflow: hidden; flex-shrink: 0; }
  .crumb-strong { color: var(--text); font-weight: 600; }
  .mark { background: var(--accent); border-radius: 8px; width: 26px; height: 26px; display: grid; place-items: center; color: white; flex-shrink: 0; }
  .topbar-right { gap: clamp(4px, 1vw, 12px); flex-shrink: 0; }
  .mp-crumb-wrap { display: inline-flex; align-items: center; gap: 6px; }
  .mp-top-only { display: none; align-items: center; gap: clamp(3px, 0.6vw, 6px); }
  .mp-top-nav { display: none; align-items: center; gap: clamp(0px, 0.5vw, 4px); min-width: 0; overflow-x: auto; scrollbar-width: none; }
  .mp-top-nav::-webkit-scrollbar { display: none; }
  .mp-top-tab {
    border: 1px solid transparent; background: transparent; color: var(--muted);
    padding: clamp(3px, 0.6vw, 5px) clamp(5px, 1.1vw, 11px); border-radius: 8px;
    font-size: clamp(10.5px, 1.6vw, 13.5px); font-weight: 500; white-space: nowrap;
    display: inline-flex; align-items: center; gap: clamp(2px, 0.4vw, 5px); flex-shrink: 0;
  }
  .mp-top-tab:hover { color: var(--text); background: var(--bg-hover); }
  .mp-top-tab[aria-pressed="true"] {
    background: var(--bg-elev); border-color: var(--border); color: var(--accent-ink); font-weight: 600;
    box-shadow: 0 1px 2px rgba(15, 23, 42, 0.05);
  }
  .mp-subbar {
    display: none; padding: 8px 16px 0; background: var(--bg); flex-shrink: 0;
  }
  .mp-subbar-inner {
    display: flex; align-items: center; gap: 4px; flex-wrap: wrap;
    background: var(--bg-panel); border-radius: 10px; padding: 4px; border: 1px solid var(--border);
  }
  .mp-subbar-btn {
    border: 0; background: transparent; color: var(--muted); padding: 5px 12px;
    border-radius: 7px; font-size: 12.5px; font-weight: 500;
  }
  .mp-subbar-btn:hover { color: var(--text); }
  .mp-subbar-btn[aria-pressed="true"] {
    background: var(--bg-elev); color: var(--accent-ink); font-weight: 600;
    box-shadow: 0 1px 2px rgba(15, 23, 42, 0.06);
  }
  /* 手动折叠侧栏或窄屏（<= 1120px）自动切换为 Magpie 顶栏模式。 */
  :root[data-nav="top"] .mp-sidebar { display: none; }
  :root[data-nav="top"] .mp-top-only { display: inline-flex; }
  :root[data-nav="top"] .mp-top-nav { display: flex; }
  :root[data-nav="top"] .mp-crumb-wrap { display: none; }
  :root[data-nav="top"] .mp-subbar.visible { display: block; }
  @media (max-width: 1120px) {
    .mp-sidebar { display: none; }
    .mp-top-only { display: inline-flex; }
    .mp-top-nav { display: flex; }
    .mp-crumb-wrap { display: none; }
    .mp-subbar.visible { display: block; }
  }
  .topbar, .conv-header { flex-shrink: 0; }
  .dot { width: 7px; height: 7px; border-radius: 50%; background: var(--muted); margin-left: 6px; }
  .dot.connected { background: var(--success); }
  .dot.degraded, .dot.connecting { background: var(--warning); }
  .dot.error { background: var(--danger); }
  .badge { display: inline-flex; align-items: center; padding: 2px 7px; border-radius: 6px; font-size: 11px; font-weight: 500; background: var(--bg-panel); color: var(--muted); overflow-wrap: anywhere; }
  .badge:empty { display: none; }
  .badge.accent { background: var(--accent-soft); color: var(--accent-ink); }
  .badge.success { background: var(--success-soft); color: var(--success); }
  .badge.warning { background: var(--warning-soft); color: var(--warning); }
  .badge.danger { background: var(--danger-soft); color: var(--danger); }
  #transportBadge { background: none; padding: 0; font-size: 12px; }
  #sseBadge.success { display: none; }
  .toggle-pill { gap: 7px; flex-direction: row-reverse; cursor: pointer; font-size: 12px; }
  .toggle-pill input { appearance: none; width: 30px; height: 18px; margin: 0; border-radius: 12px; padding: 3px; background: var(--muted); cursor: pointer; }
  .toggle-pill input::after { content: ""; display: block; width: 12px; height: 12px; background: white; border-radius: 50%; }
  .toggle-pill input:checked { background: var(--accent); }
  .toggle-pill input:checked::after { transform: translateX(12px); }
  .slider-group {
    display: inline-flex; align-items: center; gap: 8px; padding: 3px 10px;
    background: var(--bg-panel); border: 1px solid var(--border); border-radius: 999px;
  }
  .slider-group input[type="range"] { width: 110px; accent-color: var(--accent); }

  /* 会话导航与消息流各自滚动。 */
  .main { display: grid; grid-template-columns: clamp(288px, 26vw, 372px) minmax(0, 1fr); flex: 1; min-height: 0; }
  .col-left, .col-mid, #inboxList, #reviewList {
    display: flex; flex-direction: column; min-height: 0; min-width: 0; overflow: hidden;
  }
  .col-left { background: var(--bg-elev); border-right: 1px solid var(--border); }
  #inboxList, #reviewList { flex: 1; }
  .rail { display: flex; gap: 22px; margin: 0 16px; border-bottom: 1px solid var(--border); }
  .rail button { display: inline-flex; align-items: center; gap: 5px; font-size: 15px; font-weight: 600; color: var(--muted); padding: 16px 2px 12px; background: none; border: 0; border-bottom: 3px solid transparent; border-radius: 0; }
  .rail button[aria-pressed="true"] { color: var(--accent-ink); border-bottom-color: var(--accent); }
  .left-controls { padding: 14px 14px 8px; display: grid; gap: 10px; }
  #sourceSearch { padding: 9px 12px; border-radius: 9px; }
  .filter-tabs { display:flex; align-items:center; gap:clamp(8px,1vw,14px); flex-wrap:wrap; border-bottom:1px solid var(--border); }
  .filter-tab { padding:6px 1px 9px; font-size:var(--fs-sm); background:transparent; border:0; border-radius:0; color:var(--muted); border-bottom:2px solid transparent; }
  .filter-tab.active { color:var(--accent-ink); border-color:var(--accent); font-weight:600; }
  #moreFilters { margin-left:auto; display:flex; gap:4px; align-items:center; }
  #moreFilters[aria-expanded="true"] { color:var(--accent-ink); }
  #advancedFilters { display:grid; gap:10px; padding:10px; background:var(--bg-panel); border-radius:10px; }
  .filter-options, #filterSummary { display:flex; flex-wrap:wrap; gap:5px; }
  #filterSummary:empty { display:none; }
  .filter-options button, #filterSummary button { max-width:100%; overflow-wrap:anywhere; white-space:normal; font-size:12px; padding:5px 9px; border:0; background:var(--bg-elev); }
  .filter-options button.active, #filterSummary button { background:var(--accent-soft); color:var(--accent-ink); }
  .extra-filters { display:grid; gap:8px; }
  .extra-filters summary, .settings-fold > summary { cursor:pointer; font-size:var(--fs-sm); color:var(--text); }
  .extra-filters label { display:grid; gap:4px; font-size:12px; margin-top:8px; }
  .batch-actions, .draft-choice { display:flex; gap:6px; align-items:center; }
  #advancedBackdrop .drawer-body { gap:12px; padding:20px; }
  #advancedBackdrop .drawer-body > .right-section { padding:8px 0 18px; }
  #advancedBackdrop small, #advancedBackdrop .field label { color:var(--muted); font-size:12px; }
  #advancedBackdrop .drawer-body > .field label { color:var(--text); font-size:14px; font-weight:600; }
  #sourceSettingsTitle { overflow-wrap:anywhere; }
  .settings-fold { border-bottom:1px solid var(--border); padding:0 0 12px; }
  .settings-fold > summary { padding:5px 0; font-weight:600; }
  .settings-fold > summary small { display:block; margin:4px 0 0 16px; font-size:12px; font-weight:400; color:var(--muted); }
  .settings-fold[open] > summary { margin-bottom:9px; color:var(--accent-ink); }
  .settings-fold:has([data-dirty="true"]) > summary::after { content:"有未保存的修改"; color:var(--warning); font-size:12px; }
  .chat-tools { position:relative; flex:none; display:flex; align-items:center; gap:8px; margin-left:auto; }
  .chat-tools summary { list-style:none; cursor:pointer; padding:7px 11px; font-size:var(--fs-sm); border-radius:8px; }
  .chat-tools summary::-webkit-details-marker { display:none; }
  .chat-tools details[open] summary, .chat-tools summary:hover { background:var(--bg-panel); }
  .chat-tools .take-action { color:var(--accent-ink); background:var(--accent-soft); }
  .chat-tools .dots { font-size:20px; line-height:1; }
  .chat-menu { position:absolute; right:0; top:calc(100% + 6px); width:min(240px,80vw); max-height:55vh; overflow:auto; background:var(--bg-elev); border:1px solid var(--border); padding:6px; border-radius:12px; box-shadow:0 8px 28px #10182820; z-index:12; }
  .chat-menu button { display:block; width:100%; padding:9px 12px; text-align:left; border:0; background:transparent; }
  .chat-menu button:hover, .chat-menu button:focus-visible { background:var(--accent-soft); color:var(--accent-ink); }
  .chat-menu p { margin:5px 10px 8px; font-size:12px; color:var(--muted); line-height:1.6; }
  .chat-menu #detailBtn { border-bottom:1px solid var(--border); border-radius:0; }
  .extra-filters select { min-width: 0; font-size: var(--fs-sm); }
  .draft-choice > button { min-width: 0; flex: 1; }
  .draft-choice { align-items: flex-start; }
  .draft-choice input { margin-top: 13px; }
  .batch-actions { padding: 0 12px; flex-wrap: wrap; }
  .msg-card.hit > .msg-text, .msg-card.hit .reply-box { outline: 2px solid var(--accent); outline-offset: 2px; }
  .msg-card.hit { scroll-margin: 20px; }
  .media-strip button { max-width: 100%; white-space: normal; overflow-wrap: anywhere; }
  #inboxList .left-controls { max-height: 60%; overflow-y: auto; flex-shrink: 0; }
  #organizeSelect { width: auto; }
  .source-list { overflow-y: auto; padding: 4px 10px 12px; }
  .source-item { width: 100%; display: grid; grid-template-columns: 38px minmax(0, 1fr); gap: 11px; padding: 13px 10px; background: none; border: 0; border-radius: 11px; text-align: left; margin-bottom: 3px; }
  .source-item.active, .draft-mini.active { background: var(--accent-soft); }
  .avatar { width: 38px; height: 38px; background: var(--accent-soft); color: var(--accent-ink); border-radius: 50%; display: grid; place-items: center; font-size: 15px; font-weight: 600; }
  .avatar.group { border-radius: 12px; background: var(--success-soft); color: var(--success); }
  .active .avatar:not(.group) { background: var(--accent); color: #fff; }
  .source-copy { display: grid; grid-template-columns: minmax(0,1fr); gap: 4px; }
  .source-row-top, .source-meta { display: flex; justify-content: space-between; align-items: center; gap: 6px; }
  .source-title { font-weight: 600; font-size: var(--fs-base); }
  .source-title, .source-preview, .source-meta > :first-child { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .source-preview { color: var(--muted); font-size: var(--fs-sm); }
  .source-meta, .source-row-top time { color: var(--muted); font-size: var(--fs-xs); }
  .source-row-top time { white-space: nowrap; }
  .source-meta > :first-child { min-width: 0; }
  .source-row-top .badge { flex-shrink: 0; }
  .source-row-top .source-preview { flex: 1; min-width: 0; }
  .conv-header { padding: 16px 24px; background: var(--bg-elev); border-bottom: 1px solid var(--border); }
  .conv-header-top { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; }
  .conv-header-top select { width: auto; }
  .conv-header-top strong { font-size: var(--fs-lg); overflow-wrap: anywhere; }
  .conv-header-top small { color: var(--muted); display: block; margin-top: 2px; font-size: var(--fs-sm); }
  .conv-controls { display: grid; gap: 14px; }
  .conv-controls label { display: grid; gap: 6px; }
  .conv-stream { flex: 1; min-height: 0; overflow-y: auto; padding: 22px clamp(12px, 2vw, 28px); display: flex; flex-direction: column; gap: 28px; }
  .unread-dot { color: var(--accent); font-size: 9px; }
  .chat-face { position: absolute; width: 36px; height: 36px; top: 0; left: 0; overflow: hidden; font-size: 13px; }
  .chat-face img { width: 100%; height: 100%; object-fit: cover; }
  .reply-box .chat-face { left: auto; right: -46px; background: var(--accent); color: white; }
  .msg-card .reply-box.log-only { background: transparent; border: 0; padding: 2px 0; margin-right: 0; justify-items: end; }
  .msg-card .reply-box.log-only .reply-head { justify-content: flex-end; }
  .reply-head .sender-label { font-size: var(--fs-sm); color: var(--muted); }
  .quote-preview { display: flex; align-items: center; gap: 10px; border-left: 3px solid var(--accent); padding: 7px 12px; background: var(--bg-panel); color: var(--muted); font-size: var(--fs-sm); overflow-wrap: anywhere; }
  .quote-preview[hidden] { display: none; }
  .quote-preview button { flex: none; margin-left: auto; }
  .msg-card { position: relative; padding-left: 46px; display: flex; flex-direction: column; gap: 8px; flex: none; min-width: 0; }
  .msg-head { display: flex; align-items: center; gap: 10px; color: var(--muted); font-size: var(--fs-sm); }
  .msg-sender { color: var(--text); font-weight: 600; overflow-wrap: anywhere; }
  .msg-text { white-space: pre-wrap; overflow-wrap: anywhere; line-height: 1.7; font-size: var(--fs-md); }
  .msg-card > .msg-text { align-self: flex-start; max-width: 85%; padding: 11px 16px; background: var(--bg-elev); border: 1px solid var(--border); border-radius: 4px 16px 16px; }
  .msg-card > .msg-text:empty { display: none; }
  /* 富文本 Markdown / 内联图片 / 外链 / @提及 渲染样式 */
  .rich-img { max-width: 240px; max-height: 180px; object-fit: cover; border-radius: 8px; border: 1px solid var(--border); cursor: zoom-in; display: block; margin: 6px 0; background: var(--bg); }
  .rich-link { color: var(--accent-ink); text-decoration: underline; text-underline-offset: 2px; word-break: break-all; }
  .rich-link:hover { color: var(--accent); }
  .rich-code { font-family: var(--mono); font-size: 0.9em; background: var(--bg-panel); padding: 1px 5px; border-radius: 4px; border: 1px solid var(--border); }
  .rich-pre { font-family: var(--mono); font-size: 0.88em; background: var(--bg-panel); padding: 8px 10px; border-radius: 8px; border: 1px solid var(--border); overflow-x: auto; margin: 6px 0; white-space: pre; }
  .rich-quote { border-left: 3px solid var(--accent); padding: 2px 10px; color: var(--muted); margin: 4px 0; }
  .rich-mention { color: var(--accent-ink); background: var(--accent-soft); padding: 0 4px; border-radius: 4px; font-weight: 500; }
  .img-queue { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
  .img-queue:empty { display: none; }
  .img-chip { position: relative; width: 56px; height: 56px; border-radius: 8px; overflow: hidden; border: 1px solid var(--border); background: var(--bg-panel); }
  .img-chip img { width: 100%; height: 100%; object-fit: cover; display: block; }
  .img-chip button { position: absolute; top: 2px; right: 2px; width: 18px; height: 18px; padding: 0; border-radius: 50%; background: rgba(15,23,42,0.72); color: #fff; border: 0; font-size: 11px; line-height: 18px; text-align: center; }
  .md-toggle.active { background: var(--accent-soft); border-color: var(--accent); color: var(--accent-ink); font-weight: 600; }
  .btn-ico { display: inline-flex; align-items: center; gap: 6px; }
  .btn-ico svg { width: 15px; height: 15px; stroke: currentColor; fill: none; stroke-width: 1.75; stroke-linecap: round; stroke-linejoin: round; flex-shrink: 0; }
  .media-strip { display: flex; gap: 8px; flex-wrap: wrap; }
  .media-thumb {
    width: 110px; height: 82px; object-fit: cover; border-radius: 6px;
    border: 1px solid var(--border); cursor: zoom-in; background: var(--bg);
  }
  .reply-box { position: relative; margin-right: 46px; grid-template-columns: minmax(0, 1fr); align-self: flex-end; max-width: min(87%, calc(100% - 46px)); margin-top: 10px; padding: 12px 16px; background: var(--accent-soft); border-radius: 16px 4px 16px 16px; display: grid; gap: 7px; overflow-wrap: anywhere; }
  .reply-box.status-pending, .reply-box.status-blocked { background: var(--bg-elev); border: 1px dashed var(--warning); }
  .reply-box.status-discarded { background: var(--bg-panel); color: var(--muted); }
  .reply-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
  .reply-box details { font-size: 12px; color: var(--muted); cursor: pointer; }
  .composer { background: var(--bg-elev); margin: 0 clamp(14px, 3vw, 46px) 20px; padding: 16px 18px; display: flex; flex-direction: column; gap: 9px; max-height: 52%; overflow: auto; flex-shrink: 0; border: 1px solid var(--border); border-radius: 16px; box-shadow: 0 6px 24px #16284d09; }
  #manualTarget, #candidate { overflow-wrap: anywhere; white-space: pre-wrap; }
  #manualText { width: 100%; resize: vertical; min-height: 70px; }
  #rewriteInstruction { flex: 1 1 150px; min-width: 0; }
  .composer:focus-within { border-color: var(--accent); }
  .composer-head, .composer-actions { display: flex; gap: 8px; justify-content: space-between; flex-wrap: wrap; align-items: center; font-size: var(--fs-sm); color: var(--muted); }
  .composer-head, #deliveryTarget, #originalMessage { overflow-wrap: anywhere; }
  #originalMessage { border-left: 3px solid var(--border); padding-left: 9px; color: var(--muted); font-size: var(--fs-sm); max-height: 58px; overflow: auto; flex: none; }
  #composerInput { resize: vertical; min-height: 84px; padding: 10px 0; font-size: var(--fs-md); line-height: 1.6; border: 0; background: transparent; }
  #sendDraftBtn { padding: 8px 24px; }
  .composer-actions .btn-group { margin-left: auto; }
  #manualComposer .composer-actions { justify-content: space-between; }
  #manualComposer .composer-actions .btn-group { margin-left: 0; }
  .btn-group { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }

  /* Right Column: Pending Queue & Session Info */
  .right-section { padding: 12px; border-bottom: 1px solid var(--border); display: flex; flex-direction: column; gap: 8px; }
  .right-scroll { flex: 1; overflow-y: auto; padding: 10px 12px; display: flex; flex-direction: column; gap: 8px; }
  .section-title { font-size: 12px; font-weight: 600; color: var(--muted); text-transform: uppercase; letter-spacing: 0.04em; }
  .draft-mini {
    background: var(--bg-panel); border: 1px solid var(--border); border-radius: 8px;
    padding: 8px 10px; display: flex; flex-direction: column; gap: 4px; cursor: pointer;
  }
  .draft-mini:hover { border-color: var(--warning); }
  .kv-row { display: flex; justify-content: space-between; gap: 8px; font-size: 12px; }
  .kv-key { color: var(--muted); }
  .kv-val { font-family: var(--mono); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 170px; }

  /* Toast & Empty */
  .empty {
    margin: auto; text-align: center; color: var(--muted); padding: 28px 16px; max-width: 340px;
  }
  .toast {
    position: fixed; bottom: 16px; right: 16px; z-index: 90;
    background: var(--bg-panel); border: 1px solid var(--border); border-radius: 8px;
    padding: 9px 14px; box-shadow: 0 8px 24px rgba(0, 0, 0, 0.45);
    display: none; max-width: 380px;
  }
  .toast.show { display: block; }
  .toast.success { border-color: var(--success); }
  .toast.danger { border-color: var(--danger); }
  .toast.warning { border-color: var(--warning); }

  /* Full-page Settings View + Drawer (used by Session Detail) */
  .drawer-backdrop {
    position: fixed; inset: 0; background: rgba(0, 0, 0, 0.55); z-index: 50; display: none;
  }
  .drawer-backdrop.open { display: flex; justify-content: flex-end; }
  .drawer {
    width: min(560px, 94vw); height: 100%; background: var(--bg-elev);
    border-left: 1px solid var(--border); display: flex; flex-direction: column;
  }
  .drawer-head {
    padding: 14px 18px; border-bottom: 1px solid var(--border);
    display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap;
  }
  .settings-view {
    display: none; flex: 1; min-height: 0; flex-direction: column;
    overflow: hidden; background: var(--bg);
  }
  .settings-view.open { display: flex; }
  .settings-view-head {
    padding: 16px 24px 12px; border-bottom: 1px solid var(--border);
    display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap;
    background: var(--bg-elev);
  }
  .settings-view-head h2 { margin: 0; font-size: var(--fs-lg); font-weight: 650; }
  .settings-search-wrap { flex: 1; min-width: 220px; max-width: 420px; }
  .settings-search-wrap input { width: 100%; font-size: 13px; padding: 7px 11px; }
  .settings-shell { flex: 1; min-height: 0; display: flex; overflow: hidden; max-width: 1120px; width: 100%; margin: 0 auto; }
  .settings-nav {
    width: 184px; flex-shrink: 0; border-right: 1px solid var(--border);
    padding: 16px 10px; display: flex; flex-direction: column; gap: 4px;
    overflow-y: auto; background: var(--bg);
  }
  .settings-nav-btn {
    text-align: left; border: 0; background: transparent; padding: 8px 12px;
    border-radius: 8px; font-size: 13px; color: var(--muted); font-weight: 500;
  }
  .settings-nav-btn:hover { background: var(--bg-panel); color: var(--text); }
  .settings-nav-btn.active { background: var(--accent-soft); color: var(--accent-ink); font-weight: 600; }
  .settings-content { flex: 1; min-width: 0; overflow-y: auto; padding: 18px 24px 32px; display: flex; flex-direction: column; gap: 14px; }
  .github-star-link {
    display: flex; align-items: center; justify-content: space-between; gap: 8px;
    padding: 7px 10px; border-radius: 8px; border: 1px solid var(--border);
    background: var(--bg-elev); color: var(--text); text-decoration: none;
    font-size: 12px; font-weight: 500; margin-top: 6px;
  }
  .github-star-link:hover { border-color: var(--accent); color: var(--accent-ink); background: var(--accent-soft); }
  .github-star-pill { font-size: 11px; padding: 1px 6px; border-radius: 999px; background: var(--bg-panel); color: var(--muted); }
  .github-star-link:hover .github-star-pill { background: var(--bg-elev); color: var(--accent-ink); }
  .settings-section { display: none; flex-direction: column; gap: 12px; }
  .settings-section.active, .settings-shell.searching .settings-section.match { display: flex; }
  .settings-cat-title { margin: 0 0 2px; font-size: 15px; font-weight: 650; }
  .setting-row {
    display: flex; align-items: center; justify-content: space-between; gap: 14px;
    padding: 10px 0; border-bottom: 1px solid var(--border);
  }
  .setting-row:last-child { border-bottom: 0; padding-bottom: 2px; }
  .setting-copy { min-width: 0; flex: 1; }
  .setting-copy strong { display: block; font-size: 13px; font-weight: 600; color: var(--text); }
  .setting-copy small { display: block; margin-top: 2px; font-size: 12px; color: var(--muted); line-height: 1.45; }
  .adv-card h4 { margin: 0; font-size: 13px; font-weight: 650; color: var(--text); }
  .conv-status-bar {
    margin-top: 8px; padding: 7px 10px; border-radius: 9px; border: 1px solid var(--border);
    background: var(--bg-panel); font-size: 12px; display: flex; align-items: center;
    justify-content: space-between; gap: 10px; flex-wrap: wrap;
  }
  .conv-status-bar.ok { background: var(--success-soft, var(--bg-panel)); border-color: var(--success); }
  .conv-status-bar.warn { background: var(--warning-soft); border-color: var(--warning); color: var(--warning); }
  .conv-status-bar.danger { background: var(--danger-soft); border-color: var(--danger); color: var(--danger); }
  .conv-status-main { display: inline-flex; align-items: center; gap: 7px; min-width: 0; }
  .conv-status-dot { width: 8px; height: 8px; border-radius: 50%; flex-shrink: 0; background: var(--muted); }
  .conv-status-bar.ok .conv-status-dot { background: var(--success); }
  .conv-status-bar.warn .conv-status-dot { background: var(--warning); }
  .conv-status-bar.danger .conv-status-dot { background: var(--danger); }
  .conv-status-bar button { padding: 3px 9px; font-size: 11px; }
  @media (max-width: 680px) {
    .settings-shell { flex-direction: column; }
    .settings-nav { width: 100%; flex-direction: row; border-right: 0; border-bottom: 1px solid var(--border); overflow-x: auto; padding: 8px; }
    .settings-nav-btn { white-space: nowrap; }
  }
  .drawer-body { flex: 1; overflow-y: auto; padding: 14px 16px; display: flex; flex-direction: column; gap: 14px; }
  .adv-card {
    background: var(--bg-panel); border: 1px solid var(--border); border-radius: var(--radius);
    padding: 12px; display: flex; flex-direction: column; gap: 10px;
  }
  .adv-card h3 { margin: 0; font-size: 14px; }
  .field { display: flex; flex-direction: column; gap: 4px; }
  .field label { font-size: 12px; color: var(--muted); }
  .decision-card {
    background: var(--bg); border: 1px solid var(--border); border-radius: 8px;
    padding: 9px; display: flex; flex-direction: column; gap: 6px;
  }
  .code-block {
    background: var(--bg); border: 1px solid var(--border); border-radius: 6px;
    padding: 7px 9px; font-family: var(--mono); font-size: 11px; white-space: pre-wrap;
    word-break: break-all; max-height: 140px; overflow-y: auto;
  }
  .audit-item {
    border-bottom: 1px solid var(--border); padding: 6px 0; font-size: 12px;
    display: flex; flex-direction: column; gap: 2px;
  }
  .lightbox {
    position: fixed; inset: 0; background: rgba(0, 0, 0, 0.82); z-index: 80;
    display: none; align-items: center; justify-content: center; padding: 20px;
  }
  .lightbox.open { display: flex; }
  .lightbox img { max-width: 92vw; max-height: 90vh; border-radius: 8px; }
  .modal-backdrop {
    position: fixed; inset: 0; background: rgba(0, 0, 0, 0.58); z-index: 70;
    display: none; align-items: center; justify-content: center; padding: 16px;
  }
  .modal-backdrop.open { display: flex; }
  .modal-card {
    width: min(440px, 94vw); background: var(--bg-elev); border: 1px solid var(--border);
    border-radius: var(--radius); padding: 16px; display: flex; flex-direction: column; gap: 10px;
    box-shadow: 0 12px 32px rgba(0, 0, 0, 0.5);
  }
  .modal-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
  [hidden] { display: none !important; }
  .draft-mini { text-align: left; flex-shrink: 0; min-width: 0; gap: 8px; }
  .draft-mini strong, .kv-row, .audit-item { overflow-wrap: anywhere; }
  .drawer-body > * { flex-shrink: 0; }
  :focus-visible { outline: 2px solid var(--accent-ink); outline-offset: 2px; }
  #backToList { display: none; }
  @media (max-width: 560px) {
    .topbar .mark { display: none; }
  }
  @media (max-width: 730px) {
    .main { grid-template-columns: minmax(0, 1fr); }
    .main:not(.reading) .col-mid, .main.reading .col-left { display: none; }
    .topbar { padding: 0 10px; gap: 6px; }
    .topbar-right { gap: 8px; }
    .statusbar { padding: 0 8px; gap: 6px; }
    .statusbar-mono, .statusbar-sep { display: none; }
    .statusbar .toggle-pill { gap: 4px; font-size: 10.5px; }
    #backToList { display: inline-flex; align-self: flex-start; margin: 6px 10px; }
    .conv-header { padding: 10px 12px; }
    .conv-header-top > div { flex: 1; min-width: 0; }
    .reply-box { max-width: calc(100% - 46px); }
    .composer { padding: 10px; margin: 0 8px 8px; }
  }
${managementCss}
${consoleViewsCss}
</style>
</head>
<body>
<div class="app">
<div class="app-workspace">
  <!-- Magpie 风格宽屏侧边栏（窄屏或手动折叠自动转为顶栏导航） -->
  <aside class="mp-sidebar" aria-label="侧边主导航">
    <div class="mp-side-head">
      <button type="button" class="mp-icon-btn" data-toggle-nav title="切换为顶栏导航模式" aria-label="切换导航布局">
        <svg viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="16" rx="2"/><line x1="9" y1="4" x2="9" y2="20"/></svg>
      </button>
      <span class="mark" aria-hidden="true"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"><path d="M5 4h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2h-8l-6 3v-3a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Z"/></svg></span>
      <span class="mp-side-brand">钉钉网关</span>
    </div>
    <nav class="mp-side-scroll" aria-label="主导航">
      <button id="inboxNav" class="mp-nav-item" aria-pressed="true" title="会话">
        <svg viewBox="0 0 24 24"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>
        <span>会话</span>
      </button>
      <button id="botsNav" class="mp-nav-item" aria-pressed="false" title="助理与规则">
        <svg viewBox="0 0 24 24"><rect x="3" y="11" width="18" height="10" rx="2"/><circle cx="12" cy="5" r="2"/><path d="M12 7v4"/></svg>
        <span>助理与规则</span>
      </button>
      <button id="overviewNav" class="mp-nav-item" aria-pressed="false" title="概览与记录">
        <svg viewBox="0 0 24 24"><rect x="3" y="3" width="7" height="9" rx="1"/><rect x="14" y="3" width="7" height="5" rx="1"/><rect x="14" y="12" width="7" height="9" rx="1"/><rect x="3" y="16" width="7" height="5" rx="1"/></svg>
        <span>概览与记录</span>
      </button>
    </nav>
    <div class="mp-side-foot">
      <button id="openAdvancedBtn" class="mp-nav-item" aria-pressed="false" title="设置">
        <svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>
        <span>设置</span>
      </button>
      <a id="githubStarLink" class="github-star-link" href="${GITHUB_REPO_URL}" target="_blank" rel="noopener noreferrer" title="在 GitHub 查看源码并点亮 Star">
        <span style="display:inline-flex;align-items:center;gap:6px;">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 .5C5.65.5.5 5.65.5 12c0 5.08 3.29 9.39 7.86 10.91.58.11.79-.25.79-.56 0-.28-.01-1.02-.02-2-3.2.7-3.88-1.54-3.88-1.54-.52-1.33-1.28-1.68-1.28-1.68-1.05-.72.08-.7.08-.7 1.16.08 1.77 1.19 1.77 1.19 1.03 1.76 2.7 1.25 3.36.96.1-.75.4-1.25.73-1.54-2.55-.29-5.24-1.28-5.24-5.68 0-1.25.45-2.28 1.18-3.08-.12-.29-.51-1.46.11-3.05 0 0 .97-.31 3.17 1.18a11 11 0 0 1 5.78 0c2.2-1.49 3.17-1.18 3.17-1.18.62 1.59.23 2.76.11 3.05.74.8 1.18 1.83 1.18 3.08 0 4.41-2.69 5.39-5.25 5.67.41.36.78 1.06.78 2.14 0 1.54-.01 2.79-.01 3.17 0 .31.21.67.8.56A11.5 11.5 0 0 0 23.5 12C23.5 5.65 18.35.5 12 .5Z"/></svg>
          <span>GitHub</span>
        </span>
        <span class="github-star-pill">★ Star</span>
      </a>
    </div>
  </aside>

  <div class="app-stage">
  <header class="topbar">
      <div class="brand">
        <span class="mp-top-only">
          <button type="button" class="mp-icon-btn" data-toggle-nav title="展开左侧边栏" aria-label="切换导航布局">
            <svg viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="16" rx="2"/><line x1="9" y1="4" x2="9" y2="20"/></svg>
          </button>
          <span class="mark" aria-hidden="true"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"><path d="M5 4h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2h-8l-6 3v-3a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Z"/></svg></span>
        </span>
        <span class="mp-crumb-wrap">
          <span id="stageTitle">工作台 / <span class="crumb-strong">会话</span></span>
        </span>
      </div>
      <!-- 窄屏 / 折叠侧栏时的 Magpie 居中顶栏导航 -->
      <nav class="mp-top-nav" aria-label="顶部主导航">
        <button type="button" class="mp-top-tab" data-top-nav="inboxNav" aria-pressed="true">会话<span id="topPendingBadge" class="mp-nav-count"></span></button>
        <button type="button" class="mp-top-tab" data-top-nav="botsNav" aria-pressed="false">助理与规则</button>
        <button type="button" class="mp-top-tab" data-top-nav="overviewNav" aria-pressed="false">概览与记录</button>
        <button type="button" class="mp-top-tab" data-top-nav="openAdvancedBtn" aria-pressed="false">设置</button>
      </nav>
    <div class="topbar-right">
      <button type="button" class="mp-icon-btn mp-top-only" data-open-settings title="全局设置与外观" aria-label="设置">
        <svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>
      </button>
    </div>
  </header>
  <!-- 窄屏 / 顶栏模式下自动浮现的二级胶囊子导航条 -->
  <div id="mpSubbar" class="mp-subbar"><div id="mpSubbarInner" class="mp-subbar-inner"></div></div>

  ${consoleViewsHtml}
  <div id="deliverySetupBanner" class="ext-alert warn" style="margin:8px 16px 0;" hidden>
    <span id="deliverySetupBannerText"></span>
    <button type="button" id="deliverySetupOpenBtn">前往配置</button>
  </div>
  ${managementHtml}
  <!-- Full-page Settings View -->
  <section id="settingsView" class="settings-view" aria-label="设置">
    <div class="settings-view-head">
      <h2>设置</h2>
      <div class="settings-search-wrap">
        <input id="settingsSearch" type="search" aria-label="搜索设置" placeholder="🔍 搜索设置，例如 AI 标识、接管、工作时间、备份…" />
      </div>
    </div>
    <div id="settingsShell" class="settings-shell">
      <nav class="settings-nav" aria-label="设置分类">
        <button type="button" class="settings-nav-btn active" data-settings-tab="autoreply">自动回复</button>
        <button type="button" class="settings-nav-btn" data-settings-tab="general">常规与外观</button>
        <button type="button" class="settings-nav-btn" data-settings-tab="safety">安全护栏</button>
        <button type="button" class="settings-nav-btn" data-settings-tab="account">账号与连接</button>
        <button type="button" class="settings-nav-btn" data-settings-tab="approval">钉钉审批</button>
        <button type="button" class="settings-nav-btn" data-settings-tab="storage">存储与备份</button>
        <button type="button" class="settings-nav-btn" data-settings-tab="advanced">高级与诊断</button>
      </nav>
      <div id="settingsContent" class="settings-content">
        <div id="settingsSearchEmpty" class="empty" hidden>未找到匹配的设置项，请尝试更换关键词（如「AI 标识」「接管」「备份」）。</div>

        <!-- 1. 自动回复 -->
        <section class="settings-section active" data-settings-cat="autoreply" data-search="自动回复 ai 标识 角标 标注 默认助理 置信度 阈值 门槛 接管 暂停 风格">
          <h3 class="settings-cat-title">自动回复</h3>
          <div class="adv-card" data-search-item="自动回复 开关 ai 标识 角标 标注 接管">
            <div class="setting-row">
              <div class="setting-copy">
                <strong>开启自动回复</strong>
                <small>关闭时所有 AI 建议回复均进入「待审」，不会自动外发。即时生效。</small>
              </div>
              <input id="settingsAutoReplyToggle" type="checkbox" aria-label="开启自动回复" />
            </div>
            <div class="setting-row">
              <div class="setting-copy">
                <strong>自动回复显示 AI 标识</strong>
                <small>AI 自动发送或待审放行的消息在钉钉中显示 AI 标识，你手动发送的消息不受影响。即时生效。</small>
              </div>
              <input id="advAiTag" type="checkbox" aria-label="自动回复显示 AI 标识" />
            </div>
            <div class="setting-row">
              <div class="setting-copy">
                <strong>我主动发言后暂停 AI 回复（15 分钟）</strong>
                <small>检测到你在钉钉亲自发言后自动接管 15 分钟，避免 AI 抢答。即时生效。</small>
              </div>
              <input id="advSelfTakeover" type="checkbox" aria-label="我主动发言后暂停 AI 回复" />
            </div>
          </div>

          <div class="adv-card" data-search-item="默认助理 回复助理 置信度 阈值 门槛 智能判断">
            <div class="field">
              <label for="globalBotSelect">默认回复助理</label>
              <select id="globalBotSelect"></select>
              <small>未命中专用回复规则且未单独指定助理时使用，选择后立即生效。</small>
            </div>
            <div class="field">
              <label for="globalThresholdSlider">自动回复最低置信度（按置信度模式）</label>
              <div class="slider-group" title="全局置信度阈值（40%–100%）">
                <span>最低置信度</span>
                <input id="globalThresholdSlider" type="range" min="40" max="100" step="1" value="85" />
                <strong id="globalThresholdVal">85%</strong>
              </div>
              <small>低于该值时自动转入「待审」。调整后立即生效。</small>
            </div>
            <div class="btn-group">
              <button type="button" data-settings-jump="rules:policy">配置黑白名单与工作时间</button>
            </div>
          </div>

          <div class="adv-card" data-search-item="ai 回复风格 语气 简洁 正式 自定义">
            <h4>AI 回复风格</h4>
            <div class="field">
              <label for="qStyle">回复风格</label>
              <select id="qStyle">
                <option value="natural">自然礼貌（默认）</option>
                <option value="concise">简洁精炼（1–3 句直奔结论）</option>
                <option value="formal">正式商务（严谨书面语）</option>
                <option value="custom">自定义风格</option>
              </select>
            </div>
            <div class="field">
              <label for="qCustomStyle">自定义风格说明</label>
              <textarea id="qCustomStyle" rows="2" placeholder="选择「自定义风格」时生效，例如：先给结论，控制在 120 字内…"></textarea>
            </div>
            <div class="btn-group">
              <button type="button" class="primary" data-ext-op="save-style">保存回复风格</button>
            </div>
          </div>
        </section>

        <!-- 2. 常规与外观 -->
        <section class="settings-section" data-settings-cat="general" data-search="常规 外观 主题色 颜色 浅色 深色 跟随系统 布局 github star">
          <h3 class="settings-cat-title">常规与外观</h3>
          <div class="adv-card" data-search-item="主题色 明暗模式 浅色 深色 跟随系统">
            <h4>主题色与明暗模式</h4>
            <div style="display:flex; align-items:center; justify-content:space-between; gap:10px; flex-wrap:wrap;">
              <div id="themeSwatches" class="theme-swatches" role="group" aria-label="全局主题色">
                <button type="button" class="theme-swatch" data-accent="blue" style="--swatch-color:#245bd5;" title="沉稳蓝" aria-label="沉稳蓝"></button>
                <button type="button" class="theme-swatch" data-accent="teal" style="--swatch-color:#0d7a6d;" title="青黛绿" aria-label="青黛绿"></button>
                <button type="button" class="theme-swatch" data-accent="indigo" style="--swatch-color:#4f46e5;" title="靛青紫" aria-label="靛青紫"></button>
                <button type="button" class="theme-swatch" data-accent="amber" style="--swatch-color:#b45309;" title="琥珀橙" aria-label="琥珀橙"></button>
                <button type="button" class="theme-swatch" data-accent="rose" style="--swatch-color:#be185d;" title="绯红粉" aria-label="绯红粉"></button>
                <button type="button" class="theme-swatch" data-accent="slate" style="--swatch-color:#334155;" title="石墨灰" aria-label="石墨灰"></button>
              </div>
              <div id="themeModes" class="theme-modes" role="group" aria-label="明暗模式">
                <button type="button" data-theme-mode="system">跟随系统</button>
                <button type="button" data-theme-mode="light">浅色</button>
                <button type="button" data-theme-mode="dark">深色</button>
              </div>
            </div>
          </div>
          <div class="adv-card" data-search-item="github 开源 仓库 star 反馈">
            <h4>开源与支持</h4>
            <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;font-size:12px;color:var(--muted);">
              <span>如果钉钉网关对你有帮助，欢迎去 GitHub 点亮 Star 或提交 Issue 反馈。</span>
              <a class="github-star-link" style="margin-top:0;" href="${GITHUB_REPO_URL}" target="_blank" rel="noopener noreferrer">
                <span>GitHub · cwj9195/dingtalk-gateway</span>
                <span class="github-star-pill">★ Star</span>
              </a>
            </div>
          </div>
        </section>

        <!-- 3. 安全护栏与频率参数 -->
        <section class="settings-section" data-settings-cat="safety" data-search="安全 护栏 代码块 拦截 人工回复 ai 标识 限流 频率 合并窗口 草稿 有效期 轮次 滚动">
          <h3 class="settings-cat-title">安全护栏</h3>
          <div class="adv-card" data-search-item="拦截代码块 人工回复 ai 标识">
            <div style="font-size:12px; color:var(--muted);">
              出站始终自动剥离「主人 / 本轮使用工具」前缀，强制拦截本机路径、回环/私网 IP 与疑似密钥 Token。
            </div>
            <div class="setting-row">
              <div class="setting-copy">
                <strong>拦截 Markdown 代码块</strong>
                <small>检测到代码块时自动转为待审草稿。即时生效。</small>
              </div>
              <input id="advBlockCodeBlocks" type="checkbox" aria-label="拦截 Markdown 代码块" />
            </div>
            <div class="setting-row">
              <div class="setting-copy">
                <strong>人工回复也显示 AI 标识</strong>
                <small>默认关闭，仅当你希望自己手动发送的消息也带 AI 标识时开启。即时生效。</small>
              </div>
              <input id="advManualAiTag" type="checkbox" aria-label="人工回复也显示 AI 标识" />
            </div>
          </div>
          <div class="adv-card" data-search-item="限流 频率 连发合并窗口 草稿有效期 自动滚动 轮次">
            <h4>发送频率与草稿参数</h4>
            <div style="display:grid; grid-template-columns:1fr 1fr; gap:8px;">
              <div class="field">
                <label for="advRateLimit">每会话每分钟限流（条）</label>
                <input id="advRateLimit" type="number" min="1" max="60" />
              </div>
              <div class="field">
                <label for="advMergeWindow">连发合并窗口（毫秒）</label>
                <input id="advMergeWindow" type="number" min="0" max="30000" />
              </div>
            </div>
            <div style="display:grid; grid-template-columns:1fr 1fr; gap:8px;">
              <div class="field">
                <label for="advDraftLifetime">草稿有效期（1–1440 分钟）</label>
                <input id="advDraftLifetime" type="number" min="1" max="1440" required />
              </div>
              <div class="field">
                <label for="advMaxTurns">单会话自动滚动上限（轮次，0=不限）</label>
                <input id="advMaxTurns" type="number" min="0" max="500" />
              </div>
            </div>
            <div class="btn-group">
              <button id="saveGuardrailBtn" class="primary">保存频率与草稿参数</button>
            </div>
          </div>
          <div class="adv-card" data-search-item="通知来源过滤 工作汇报 日志 钉钉运动 忽略名单">
            <h4>通知来源过滤</h4>
            <small>内置已过滤「工作汇报(日志)」「钉钉运动」「钉钉电话」等系统推送，不进入会话列表也不触发 AI。下方填写额外要忽略的来源名称关键词（逗号或换行分隔），保存后同时清理已留存记录。</small>
            <div class="field">
              <label for="advIgnoredSources">额外忽略来源</label>
              <textarea id="advIgnoredSources" rows="2" placeholder="例如：考勤提醒, 系统公告"></textarea>
            </div>
            <div class="btn-group"><button id="saveIgnoredSourcesBtn" class="primary">保存忽略名单</button></div>
          </div>
        </section>

        <!-- 4. 账号与连接 -->
        <section class="settings-section" data-settings-cat="account" id="connectionSettings" data-search="账号 连接 通道 机器人 robotcode clientid stream dws profile 凭证 重连 模拟消息 演练 活跃会话">
          <h3 class="settings-cat-title">账号与连接</h3>
          <div class="adv-card" data-search-item="当前账号 端口 活跃会话 重连 刷新助理 模拟消息">
            <h4>当前运行状态</h4>
            <div class="kv-row"><span class="kv-key">发送身份</span><span id="kvWriteMode" class="kv-val">-</span></div>
            <div class="kv-row"><span class="kv-key">本地回环端口</span><span id="kvPort" class="kv-val">-</span></div>
            <div class="kv-row"><span class="kv-key">当前账号</span><span id="kvSelfIdentity" class="kv-val">-</span></div>
            <div class="kv-row"><span class="kv-key">当前来源会话</span><span id="kvSession" class="kv-val">-</span></div>
            <div class="kv-row"><span class="kv-key">最近回复耗时</span><span id="kvLatestLatency" class="kv-val">-</span></div>
            <div class="btn-group">
              <button id="openDryRunBtn" class="ghost" title="发送不会触发真实钉钉外发的本地演练消息">模拟消息</button>
              <button id="refreshBotsBtn">刷新助理</button>
              <button id="reconnectBtn">重连通道</button>
            </div>
            <details>
              <summary style="cursor:pointer;font-size:12px;color:var(--muted);">查看全部活跃会话映射</summary>
              <div id="sessionMappingsList" style="display:flex; flex-direction:column; gap:6px; max-height:170px; overflow-y:auto; margin-top:8px;"></div>
            </details>
          </div>
          <div class="adv-card" data-search-item="投递终端工作区 deliveryWorktree 新设备配置 提醒">
            <h4>投递终端工作区</h4>
            <div id="deliverySetupNotice" class="ext-alert warn" hidden></div>
            <div class="field">
              <label for="advDeliveryWorktree">Bot 所在文件夹路径或工作区选择器（留空自动检测）</label>
              <input id="advDeliveryWorktree" type="text" placeholder="留空自动检测，例如 path:/.../bots/..." />
            </div>
            <div class="btn-group"><button id="saveDeliveryWorktreeBtn" class="primary">保存投递工作区</button></div>
          </div>
          <div class="adv-card" data-search-item="收发账号 机器人 读写通道 dws stream 凭证 robotcode clientid clientsecret">
            <h4>收发通道与机器人凭证</h4>
            <div class="field">
              <label for="advWritePrimaryMode">发消息时使用</label>
              <select id="advWritePrimaryMode">
                <option value="dws_user">我的钉钉账号（群聊自动 @ 原发送人）</option>
                <option value="bot_first">优先使用机器人（Stream 或企业机器人）</option>
              </select>
            </div>
            <div class="field">
              <label for="advReadMode">从哪里接收消息</label>
              <select id="advReadMode">
                <option value="dws_only">仅 dws 监听（推荐）</option>
                <option value="dual">dws + 企业应用 Stream 双源</option>
                <option value="stream_only">仅企业应用 Stream WebSocket</option>
              </select>
            </div>
            <label class="toggle-pill" style="width:fit-content;">
              <input id="advAllowFallback" type="checkbox" />
              <span>机器人发送失败时，允许改用我的账号发送</span>
            </label>
            <div class="field">
              <label for="advDwsProfile">dws 多组织 Profile（可选）</label>
              <input id="advDwsProfile" type="text" placeholder="留空使用默认组织" />
            </div>
            <div class="btn-group">
              <button id="saveChannelBtn" class="primary">保存通道配置</button>
              <button id="detectDingBotsBtn">查找钉钉机器人</button>
            </div>
            <div id="detectedDingBotsBox" class="btn-group"></div>
            <div id="secretsStatusBox" class="btn-group"></div>
            <div class="field">
              <label for="advRobotCode">robotCode（加密保存至 orca.secrets）</label>
              <input id="advRobotCode" type="password" placeholder="留空不覆盖已有值" />
            </div>
            <div class="field">
              <label for="advClientId">clientId / AppKey（可选）</label>
              <input id="advClientId" type="password" placeholder="留空不覆盖已有值" />
            </div>
            <div class="field">
              <label for="advClientSecret">clientSecret / AppSecret（可选）</label>
              <input id="advClientSecret" type="password" placeholder="留空不覆盖已有值" />
            </div>
            <div><button id="saveSecretsBtn" class="primary">保存加密凭证</button></div>
          </div>
        </section>

        <!-- 5. 在钉钉里审批 -->
        <section class="settings-section" data-settings-cat="approval" data-search="审批 终端审批 裁决 授权 钉钉里审批">
          <h3 class="settings-cat-title">钉钉审批</h3>
          <div class="adv-card" data-search-item="终端审批 推送目标 审批人员">
            <label class="toggle-pill" style="width:fit-content;">
              <input id="advDecisionEnabled" type="checkbox" />
              <span>允许在钉钉处理终端审批</span>
            </label>
            <div class="field">
              <label for="advDecisionTargetType">推送目标类型</label>
              <select id="advDecisionTargetType">
                <option value="group">群聊（openConversationId）</option>
                <option value="direct">单聊（openDingTalkId）</option>
              </select>
            </div>
            <div class="field">
              <label for="advDecisionTarget">接收审批的会话 ID</label>
              <input id="advDecisionTarget" type="text" placeholder="openConversationId 或 openDingTalkId" />
            </div>
            <div class="field">
              <label for="advApprovers">允许审批的人员 ID（用逗号分隔）</label>
              <input id="advApprovers" type="text" placeholder="为空时默认拒绝一切钉钉回流裁决" />
            </div>
            <div><button id="saveDecisionCfgBtn" class="primary">保存审批配置</button></div>
            <div id="decisionsList" style="display:flex; flex-direction:column; gap:8px;"></div>
          </div>
        </section>

        ${settingsOpsHtml}
      </div>
    </div>
  </section>
  <main class="main">
    <aside class="col-left">
      <div id="reviewList" hidden>
      <div class="left-controls">
        <div class="review-filter-bar" id="reviewFilterBar" style="padding:0;">
          <button type="button" class="active" data-rfilter="all">全部</button>
          <button type="button" data-rfilter="blocked">风险拦截</button>
          <button type="button" data-rfilter="failed">发送失败</button>
        </div>
        <div class="batch-actions" style="padding:0;"><button id="pickAll">全选</button><button id="ignoreSelected" class="danger" disabled>忽略所选 (0)</button></div>
      </div>
      <div id="pendingQueueList" class="right-scroll"></div>
      </div>
      <div id="inboxList">
      <div class="left-controls">
        <input id="sourceSearch" aria-label="搜索会话" type="search" placeholder="搜索会话或消息  /" />
        <div id="filterTabs">
          <div class="filter-tabs">
            <button class="filter-tab active" data-filter="all">全部</button>
            <button class="filter-tab" data-filter="unread">未读 <span id="unreadTotal"></span></button>
            <button class="filter-tab" data-filter="pending">待审 <span id="pendingBadge" class="mp-nav-count"></span></button>
            <button class="filter-tab" id="moreFilters" aria-expanded="false" aria-controls="advancedFilters">
              <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><path d="M1 4h14M1 12h14M5 1v6m6 2v6"/></svg>筛选
            </button>
          </div>
          <div id="advancedFilters" hidden>
            <div class="filter-options" aria-label="查看会话">
              <button data-filter="held">我接管的</button><button data-filter="starred">有收藏</button><button data-filter="archived">已归档</button>
            </div>
            <div class="filter-options" id="typeFilter" aria-label="会话类型">
              <button data-type="direct">私聊</button><button data-type="group">群聊</button><button data-type="at_me">@我</button><button data-type="muted">免打扰</button>
            </div>
            <details class="extra-filters"><summary>按助理或回复方式查找</summary>
              <label>负责助理<select id="assistantFilter"><option value="">全部助理</option></select></label>
              <label>回复方式<select id="modeFilter"><option value="">全部方式</option></select></label>
            </details>
          </div>
        </div>
        <div id="filterSummary"></div>
      </div>
      <div id="sourceList" class="source-list"></div>
      </div>
    </aside>

    <!-- Middle: Conversation & Suggestion Workbench -->
    <section class="col-mid">
      <button id="backToList">‹ 返回列表</button>
      <div id="convHeader" class="conv-header"></div>
      <div id="convStream" class="conv-stream">
        <div class="empty">在左侧选择一个消息来源，查看实时消息流、图片与 Bot 建议回复。</div>
      </div>
      <div id="manualComposer" class="composer" style="display:none;">
        <div class="composer-head"><strong>人工回复</strong><span id="manualTarget"></span></div>
        <div id="quotePreview" class="quote-preview" aria-live="polite" hidden></div>
        <div id="manualImgQueue" class="img-queue"></div>
        <textarea id="manualText" rows="3" maxlength="10000" aria-label="人工回复正文" placeholder="输入回复（支持 Cmd+V 粘贴截图，Cmd/Ctrl+Enter 发送）"></textarea>
        <div class="composer-actions">
          <div class="btn-group">
            <input id="manualImgInput" type="file" accept="image/png,image/jpeg,image/webp,image/gif" multiple hidden />
            <button type="button" id="manualImgBtn" class="btn-ico" title="添加图片（最多 4 张）"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="8.5" cy="9" r="1.5"/><path d="M21 16l-5-5-4 4-2-2-5 5"/></svg>图片</button>
            <button type="button" id="manualMdBtn" class="md-toggle btn-ico" title="切换 Markdown 格式发送"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M7 15V9l2.5 3L12 9v6M16 9v6M14 13l2 2 2-2"/></svg>MD</button>
          </div>
          <div class="btn-group"><button type="button" id="manualClear" class="btn-ico" title="清空输入与已添加图片"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6"/></svg>清空</button><button type="button" class="primary btn-ico" id="manualSend"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M21 3L10 14M21 3l-7 18-4-7-7-4 18-7z"/></svg><span id="manualSendLabel">发送回复</span></button></div>
        </div>
      </div>
      <div id="composer" class="composer" style="display:none;">
        <div class="composer-head">
          <span id="composerTitle">待审草稿</span>
          <span id="composerMeta"></span>
        </div>
        <strong id="deliveryTarget"></strong>
        <div id="originalMessage"></div>
        <textarea aria-label="回复正文" id="composerInput" placeholder="可在此直接编辑回复正文（自动跨端同步，Cmd/Ctrl+Enter 发送）…"></textarea>
        <div class="btn-group">
          <input id="rewriteInstruction" maxlength="500" aria-label="修改要求" placeholder="修改要求（可选），如简短一点" />
          <button id="rewriteBtn">重新生成</button>
        </div>
        <div class="reply-box" id="candidate" hidden></div>
        <button id="adoptCandidate" hidden>采用候选稿</button>
        <div class="composer-actions">
          <span id="composerReason" class="badge warning"></span>
          <div class="btn-group">
            <button id="discardDraftBtn" class="danger">忽略</button>
            <button id="restoreDraftBtn">恢复原稿</button>
            <button id="sendDraftBtn" class="primary">发送</button>
          </div>
        </div>
      </div>
    </section>

  </main>
  </div>
</div>

<div id="detailBackdrop" class="drawer-backdrop">
  <div class="drawer" role="dialog" aria-label="会话详情">
    <div class="drawer-head"><strong id="sourceSettingsTitle">会话设置</strong><button id="closeDetailBtn">关闭</button></div>
    <div id="sourceDetails" class="drawer-body"></div>
  </div>
</div>
<footer class="statusbar" role="status" aria-label="网关状态栏">
  <div class="statusbar-left">
    <button type="button" id="statusGwBtn" class="statusbar-btn" title="点击打开全局设置与诊断">
      <span id="transportDot" class="dot"></span>
      <span id="transportBadge" class="badge">加载中</span>
    </button>
    <span class="statusbar-sep">·</span>
    <span id="statusGwAddr" class="statusbar-mono">127.0.0.1:55128</span>
    <button id="sseBadge" class="badge" title="重新连接钉钉网关">同步中</button>
  </div>
  <div class="statusbar-right">
    <button type="button" id="statusPendingBtn" class="statusbar-btn accent" hidden title="前往待审核队列"></button>
    <button type="button" id="statusEmergencyBtn" class="statusbar-btn" title="一键暂停或恢复所有自动外发">紧急停止</button>
    <label class="toggle-pill" title="启用或暂停钉钉入站监听">
      <input id="listeningToggle" type="checkbox" />
      <span>全局监听</span>
    </label>
    <label class="toggle-pill" title="关闭时所有 Bot 建议回复均进入待审核草稿">
      <input id="autoReplyToggle" type="checkbox" />
      <span>全局自动回复</span>
    </label>
  </div>
</footer>
</div>

<!-- Dry-Run Simulation Modal -->
<div id="dryRunBackdrop" class="modal-backdrop">
  <div class="modal-card" role="dialog" aria-label="模拟消息">
    <div class="modal-head">
      <strong>模拟消息</strong>
      <button id="closeDryRunBtn" class="ghost">关闭</button>
    </div>
    <div style="font-size:12px; color:var(--muted);">
      服务端强制 <code style="font-family:var(--mono);">dryRun=true</code>：走真实 SourceStore、路由与 Bot MCP 回调链路，但物理跳过所有真实钉钉外发。
    </div>
    <div class="field">
      <label for="dryRunBotSelect">目标 Orca Bot</label>
      <select id="dryRunBotSelect"></select>
    </div>
    <div class="field">
      <label for="dryRunEventType">模拟事件类型</label>
      <select id="dryRunEventType">
        <option value="direct">私聊（direct）</option>
        <option value="at_me">群 @我（at_me）</option>
      </select>
    </div>
    <div class="field">
      <label for="dryRunSenderName">模拟发送人昵称</label>
      <input id="dryRunSenderName" type="text" value="演练测试用户" />
    </div>
    <div class="field">
      <label for="dryRunText">演练消息正文</label>
      <textarea id="dryRunText" rows="3" placeholder="输入测试消息…">这是一条 Dry-Run 演练消息，请简短回复确认收到。</textarea>
    </div>
    <div class="btn-group" style="justify-content:flex-end;">
      <button id="cancelDryRunBtn">取消</button>
      <button id="submitDryRunBtn" class="primary">发送演练 (Dry-Run)</button>
    </div>
  </div>
</div>

<!-- Image Lightbox -->
<div id="lightbox" class="lightbox"><img id="lightboxImg" alt="入站图片大图预览" /></div>

<!-- Toast -->
<div id="toast" class="toast"></div>

<script>
(() => {
  /** 工作台当前视图、筛选和未提交编辑，均限本窗口。 */
  const state = {
    snapshot: null,
    orcaBots: [],
    dingtalkBots: [],
    selectedSourceKey: '',
    selectedDraftId: '',
    filter: 'all',
    /** 可叠加在未读、待审等视图上的会话类型。 */
    sourceType: '',
    search: '',
    /** 本窗口的编辑与进行中请求按草稿 ID 隔离。 */
    draftEditedMap: Object.create(null),
    submitting: new Set(),
    /** 单个会话的未保存规则只在明确保存或重置时移除。 */
    sourceEdits: new Map(),
    /** 仅本窗口保留批量选择，刷新后不自动恢复。 */
    picked: new Set(),
    /** 在途批量操作锁。 */
    discarding: false,
    /** 保存失败状态供人工核对后再次尝试。 */
    failed: new Set(),
    review: false,
    reviewFilter: 'all'
  };

  const $ = (id) => document.getElementById(id);
  let toastTimer = null;

  function escapeHtml(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  /** 将消息正文中的 Markdown 图片、外链、代码块、行内代码、粗体、引用与 @提及安全渲染为富文本。 */
  function renderRichText(raw) {
    const src = String(raw == null ? '' : raw)
      .replace(/\\[图片消息\\]\\(mediaId=[^)]+\\)(?:\\s*注意：[^\\n]*)?/g, '')
      .trim();
    if (!src) return '';
    const slots = [];
    const stash = (html) => {
      const idx = slots.push(html) - 1;
      return '\\u0000SLOT' + idx + '\\u0000';
    };
    let s = escapeHtml(src);
    s = s.replace(/\`\`\`[a-zA-Z0-9_-]*\\n([\\s\\S]*?)\`\`\`/g, (_, code) =>
      stash('<pre class="rich-pre"><code>' + code.replace(/\\n$/, '') + '</code></pre>')
    );
    s = s.replace(/!\\[([^\\]]*)\\]\\((https?:\\/\\/[^)\\s]+)\\)/g, (_, alt, url) =>
      stash('<img class="rich-img" loading="lazy" referrerpolicy="no-referrer" src="' + url + '" data-preview-src="' + url + '" alt="' + (alt || '图片') + '" />')
    );
    s = s.replace(/\\[([^\\]]+)\\]\\((https?:\\/\\/[^)\\s]+)\\)/g, (_, label, url) =>
      stash('<a class="rich-link" href="' + url + '" target="_blank" rel="noopener noreferrer">' + label + '</a>')
    );
    s = s.replace(/(https?:\\/\\/[^\\s<>"'\\u0000]+)/g, (url) =>
      stash('<a class="rich-link" href="' + url + '" target="_blank" rel="noopener noreferrer">' + url + '</a>')
    );
    s = s.replace(/\`([^\`\\n]+)\`/g, (_, code) => stash('<code class="rich-code">' + code + '</code>'));
    s = s.replace(/\\*\\*([^\\*\\n]+)\\*\\*/g, '<strong>$1</strong>');
    s = s.replace(/(^|\\n)&gt; ?([^\\n]+)/g, '$1<div class="rich-quote">$2</div>');
    s = s.replace(/(^|[\\s，。！？、])(@[\\u4e00-\\u9fa5A-Za-z0-9_\\-]{1,24})/g, '$1<span class="rich-mention">$2</span>');
    return s.replace(/\\u0000SLOT(\\d+)\\u0000/g, (_, idx) => slots[Number(idx)] || '');
  }

  function showToast(text, tone = 'success') {
    const el = $('toast');
    el.textContent = text;
    el.className = 'toast show ' + tone;
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.className = 'toast'; }, 3200);
  }

  /**
   * @param ts 消息时间戳。
   * @returns 当天显示时分，历史记录附带日期。
   */
  function formatTime(ts) {
    if (!ts) return '';
    try {
      /** 按本机日期区分今天和历史消息。 */
      const date = new Date(ts);
      return date.toLocaleString('zh-CN', {
        ...(date.toDateString() === new Date().toDateString() ? {} : { month: 'numeric', day: 'numeric' }),
        hour: '2-digit', minute: '2-digit'
      });
    } catch {
      return '';
    }
  }

  async function apiGet(path) {
    const res = await fetch(path, { credentials: 'same-origin' });
    const data = await res.json();
    if (!res.ok && data.snapshot) state.snapshot = data.snapshot;
    if (!res.ok) throw new Error(data.message || data.error || ('HTTP ' + res.status));
    return data;
  }

  async function apiPost(path, body = {}) {
    const res = await fetch(path, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
    const data = await res.json();
    if (!res.ok && data.snapshot) state.snapshot = data.snapshot;
    if (!res.ok) throw new Error(data.message || data.error || ('HTTP ' + res.status));
    return data;
  }

  function statusMeta(st) {
    switch (st) {
      case 'auto_sent': return { label: '自动已发', cls: 'success' };
      case 'manual_sent': return { label: '人工已发', cls: 'success' };
      case 'pending': return { label: '待审核', cls: 'warning' };
      case 'blocked': return { label: '护栏拦截', cls: 'danger' };
      case 'discarded': return { label: '已忽略', cls: '' };
      default: return { label: '已收到', cls: '' };
    }
  }

  function transportMeta(st) {
    switch (st) {
      case 'connected': return { label: '监听中', cls: 'success' };
      case 'connecting': return { label: '连接中', cls: 'accent' };
      case 'degraded': return { label: '重连中', cls: 'warning' };
      case 'error': return { label: '通道异常', cls: 'danger' };
      default: return { label: '已暂停', cls: '' };
    }
  }

  function latencyBadgeCls(totalMs) {
    if (totalMs >= 25000) return 'danger';
    if (totalMs >= 10000) return 'warning';
    if (totalMs < 5000) return 'success';
    return 'accent';
  }

  function formatLatencyText(lat) {
    if (!lat || typeof lat.totalMs !== 'number') return '';
    return '总计 ' + lat.totalMs + 'ms · 入站 ' + lat.gatewayInMs + 'ms · 思考 ' + lat.botThinkMs + 'ms · 发送 ' + lat.outboundSendMs + 'ms';
  }

  function pickLatestLatency(snap) {
    const audits = (snap && snap.auditLogs) || [];
    const sent = audits.find((a) => a && a.action === 'outbound_sent' && a.latency);
    if (sent && sent.latency) return sent.latency;
    const any = audits.find((a) => a && a.latency);
    return any ? any.latency : null;
  }

  /** 仅刷新详情中的生效值，保留还未保存的表单。 */
  function renderPolicy() {
    if (!$('currentPolicy')) return;
    /** 群聊以最近一条消息的发送者为准。 */
    const policy = state.snapshot.sources.find(s => s.sourceKey === $('sourceDetails').dataset.key)?.policy;
    $('currentPolicy').textContent = policy ? ['按最近一条消息计算 · ' + policy.status, ...policy.lines].join('\\n') : '';
  }

  /** @param source 最近来源。@returns 当前规则分配的助理名称。 */
  function effectiveBotForSource(source) {
    if (source?.policy) return source.policy.bot;
    /** 旧快照缺少策略时使用全局助理。 */
    const defBot = (state.snapshot && state.snapshot.settings && state.snapshot.settings.defaultBotName) || '钉钉对外助理';
    return (source && source.botNameOverride) || defBot;
  }

  /** 同步全局连接和待审计数，拖动中的阈值由编辑者控制。 */
  function renderTopbar() {
    /** 状态栏始终反映当前网关状态。 */
    const snap = state.snapshot;
    if (!snap) return;
    const tm = transportMeta(snap.transport.overall);
    $('transportDot').className = 'dot ' + snap.transport.overall;
    if ($('statusGwAddr')) {
      $('statusGwAddr').textContent = snap.transport.loopbackPort
        ? ('127.0.0.1:' + snap.transport.loopbackPort)
        : '未启动';
    }
    $('transportBadge').className = 'badge ' + tm.cls;
    $('transportBadge').textContent = tm.label;
    const pendText = snap.drafts.length > 0 ? String(snap.drafts.length) : '';
    $('pendingBadge').textContent = pendText;
    $('pendingBadge').className = 'mp-nav-count';
    if ($('topPendingBadge')) $('topPendingBadge').textContent = pendText;
    if ($('statusPendingBtn')) {
      $('statusPendingBtn').hidden = snap.drafts.length === 0;
      $('statusPendingBtn').textContent = snap.drafts.length > 0 ? ('待审核 ' + snap.drafts.length) : '';
    }
    if ($('statusEmergencyBtn')) {
      const stopOn = Boolean(snap.safetyPolicy?.emergencyStop);
      $('statusEmergencyBtn').textContent = stopOn ? '已紧急停止（点击解除）' : '紧急停止';
      $('statusEmergencyBtn').className = 'statusbar-btn ' + (stopOn ? 'danger' : '');
    }
    $('listeningToggle').checked = !!snap.settings.listeningEnabled;
    $('autoReplyToggle').checked = !!snap.settings.autoReplyMasterSwitch;
    if ($('settingsAutoReplyToggle')) $('settingsAutoReplyToggle').checked = !!snap.settings.autoReplyMasterSwitch;
    const pct = Math.round((snap.settings.defaultConfidenceThreshold || 0.85) * 100);
    if (!$('globalThresholdSlider').dataset.editing) {
      $('globalThresholdSlider').value = String(pct);
      $('globalThresholdVal').textContent = pct + '%';
    }
    $('reconnectBtn').disabled = !snap.settings.listeningEnabled;
  }

  /** @param source 当前会话。@returns 当前历史中仍未读的真实入站数。 */
  function unread(source) {
    return source.messages.filter(m => m.unread && !m.dryRun).length;
  }

  /** @param message 历史记录。@returns 匹配的正文、回复或附件名，供列表摘要与消息定位复用。 */
  function historyHit(message) {
    /** 仅按字面量匹配，避免把用户输入当作正则表达式。 */
    const query = state.search.trim().toLowerCase();
    if (!query || state.review) return '';
    return [message.text, message.senderName, message.sentReply, message.suggestedReply,
      ...(message.manualReplies || []).map(r => r.text), ...(message.media || []).map(f => f.fileName)]
      .find(text => text && text.toLowerCase().includes(query)) || '';
  }

  /** @param source 当前快照。@param action 目标状态。只提交当前可见版本中的消息 ID。 */
  async function organize(source, action) {
    if (!source || !action) return;
    /** 标未读仅修改最后一条真人来信，批量已读保留并发新消息。 */
    const ids = source.messages.filter(m => !m.dryRun).map(m => m.id);
    try {
      state.snapshot = (await apiPost('/api/sources/organize', {
        sourceKey: source.sourceKey, action, messageIds: action === 'unread' ? ids.slice(-1) : ids
      })).snapshot;
      if (state.selectedSourceKey === source.sourceKey && !state.review &&
          !getFilteredSources().some(s => s.sourceKey === source.sourceKey)) {
        document.querySelector('.main').classList.remove('reading');
      }
    } catch (error) { showToast(error.message, 'danger'); }
    renderAll();
  }

  /** 更新筛选候选，已有选择不被实时快照重置。 */
  function renderFilters() {
    /** 最近来源可能有尚未被发现的助理。 */
    const names = new Set(state.snapshot.sources.map(s => effectiveBotForSource(s)).filter(Boolean));
    /** 保留当前选中项以免来源重新分配后列表意外放宽。 */
    const active = $('assistantFilter').value;
    if (active) names.add(active);
    /** 相同列表不重建下拉项，避免中断用户操作。 */
    const options = '<option value="">全部助理</option>' + [...names].sort().map(name =>
      '<option value="' + escapeHtml(name) + '">' + escapeHtml(name) + '</option>').join('');
    if ($('assistantFilter').dataset.options !== options) {
      $('assistantFilter').innerHTML = options;
      $('assistantFilter').dataset.options = options;
      $('assistantFilter').value = active;
    }
    /** 显示已生效的条件，直接从原控件取名称，避免两套文案。 */
    const summary = $('filterSummary');
    summary.replaceChildren();
    for (const button of $('filterTabs').querySelectorAll('[data-filter], [data-type]')) {
      /** 类别与会话类型分别单选。 */
      const selected = button.dataset.filter === state.filter || button.dataset.type === state.sourceType;
      button.classList.toggle('active', selected);
      button.setAttribute('aria-pressed', String(selected));
    }
    for (const control of $('advancedFilters').querySelectorAll('button.active, select')) {
      if (control.tagName === 'SELECT' && !control.value) continue;
      /** 每个附加条件都能独立清除。 */
      const chip = document.createElement('button');
      chip.textContent = (control.selectedOptions?.[0]?.textContent || control.textContent) + ' ×';
      chip.onclick = () => {
        if (control.dataset.type) state.sourceType = '';
        else if (control.dataset.filter) state.filter = 'all';
        else control.value = '';
        renderAll();
      };
      summary.appendChild(chip);
    }
    $('unreadTotal').textContent = state.snapshot.sources.reduce((n,s) => n + unread(s), 0) || '';
  }

  /** 选择只绑定草稿 ID，列表重排或新增草稿不会扩大忽略范围。 */
  function renderBatch() {
    for (const id of state.picked) {
      if (!state.snapshot.drafts.some(d => d.id === id && !d.sending)) state.picked.delete(id);
    }
    $('ignoreSelected').textContent = '忽略所选 (' + state.picked.size + ')';
    $('ignoreSelected').disabled = !state.picked.size || state.discarding;
    $('pickAll').disabled = !state.snapshot.drafts.length || state.discarding;
    $('pickAll').textContent = state.picked.size ? '取消选择' : '全选';
  }

  /** 用户确认后提交独立快照，失败时保留原有正文。 */
  async function ignoreSelected() {
    if (!state.picked.size || state.discarding) return;
    /** 确认期间固定范围，后续新入队的草稿保持待审。 */
    const ids = [...state.picked];
    if (!window.confirm('确定忽略所选 ' + ids.length + ' 条草稿？未发送的编辑将被清除，不会发送消息。')) return;
    state.discarding = true;
    for (const id of ids) state.submitting.add(id);
    renderAll();
    try {
      state.snapshot = (await apiPost('/api/drafts/discard-many', {ids})).snapshot;
      for (const id of ids) { saveEdit(id, null); state.picked.delete(id); }
      showToast('已忽略 ' + ids.length + ' 条草稿');
    } catch (err) { showToast(err.message, 'danger'); }
    finally {
      state.discarding = false;
      for (const id of ids) state.submitting.delete(id);
      renderAll();
    }
  }

  /** @returns 匹配当前搜索和分类的会话。 */
  function getFilteredSources() {
    /** 本轮搜索使用同一份会话列表。 */
    const snap = state.snapshot;
    if (!snap) return [];
    const q = state.search.trim().toLowerCase();
    return (snap.sources || []).filter((s) => {
      if (state.filter === 'archived' && !s.archived) return false;
      if (state.filter === 'unread' && !unread(s)) return false;
      if (state.filter === 'starred' && !s.messages.some((m) => m.starred)) return false;
      if (s.archived && !q && state.filter === 'all') return false;
      if ($('assistantFilter').value && $('assistantFilter').value !== effectiveBotForSource(s)) return false;
      if ($('modeFilter').value && $('modeFilter').value !== s.policy?.mode) return false;
      /** 会话类型独立于未读和待审状态。 */
      const tf = state.sourceType;
      if (tf === 'direct' && s.chatType !== 'direct') return false;
      if (tf === 'group' && s.chatType !== 'group') return false;
      if (tf === 'at_me' && s.eventType !== 'at_me') return false;
      if (tf === 'muted' && !s.muted) return false;
      if (state.filter === 'pending' && !(s.pendingDraftCount > 0)) return false;
      if (state.filter === 'held' && !s.policy?.until) return false;
      if (q) {
        const hay = [s.chatName, s.senderName, s.lastMessagePreview, s.sourceKey, effectiveBotForSource(s)]
          .join(' ').toLowerCase();
        if (!hay.includes(q) && !s.messages.some(historyHit)) return false;
      }
      return true;
    });
  }

  /** 同步来源列表和选中项，无匹配时清空会话视图。 */
  function renderSourceList() {
    if (!state.snapshot) return;
    if (state.review) {
      /** 优先保留当前待审项，找不到会话的历史草稿仍可单独审核。 */
      const active = state.snapshot.drafts.find((d) => d.id === state.selectedDraftId) || state.snapshot.drafts[0];
      state.selectedDraftId = active?.id || '';
      state.selectedSourceKey = active?.sourceKey || state.snapshot.sources.find((s) => s.conversationId === active?.conversationId)?.sourceKey || '';
      return;
    }
    const listEl = $('sourceList');
    const sources = getFilteredSources();
    if (sources.length === 0) {
      state.selectedSourceKey = '';
      listEl.innerHTML = state.search || state.filter !== 'all' || $('filterSummary').childElementCount
        ? '<div class="empty">没有匹配的会话，请调整搜索或筛选条件。</div>'
        : '<div class="empty">暂无会话<br/>收到消息后将在这里显示。</div>';
      return;
    }
    if (!state.selectedSourceKey || !sources.some((s) => s.sourceKey === state.selectedSourceKey)) {
      state.selectedSourceKey = sources[0].sourceKey;
    }
    listEl.innerHTML = sources.map((s) => {
      const active = s.sourceKey === state.selectedSourceKey ? ' active' : '';
      /** 列表只提示接管和非默认分配，完整身份保留在会话标题。 */
      const bot = s.policy?.until
        ? (s.policy.until < 0 ? '我在回复 · 手动恢复' : '接管至 ' + new Date(s.policy.until).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }))
        : s.policy && !s.policy.bot ? '未分配' : s.policy?.bot !== state.snapshot.settings.defaultBotName ? s.policy?.bot : '';
      /** 优先展示实际命中的历史片段。 */
      const hit = state.search ? s.messages.findLast(historyHit) : null;
      /** 来源状态与名称分开转义。 */
      const flags = [s.eventType === 'at_me' && '@我', s.pinned && '置顶', s.muted && '免打扰', s.archived && '已归档', bot].filter(Boolean);
      /** 有未读时在待审数量旁标记。 */
      const count = unread(s);
      /** 待审数量独立于已读状态。 */
      const pendingHtml = s.pendingDraftCount > 0
        ? '<span class="badge warning">待审 ' + s.pendingDraftCount + '</span>'
        : '';
      /** 群聊和单聊沿用各自的头像形状。 */
      const avatarInner = s.avatarUrl
        ? '<img referrerpolicy="no-referrer" loading="lazy" src="' + escapeHtml(s.avatarUrl) + '" alt="" style="width:100%;height:100%;object-fit:cover;border-radius:inherit;display:block;" />'
        : escapeHtml(Array.from(s.chatName || s.senderName || '钉')[0]);
      return '<button class="source-item' + active + '" data-source-key="' + escapeHtml(s.sourceKey) + '">' +
        '<span aria-hidden="true" class="avatar' + (s.chatType === 'group' ? ' group' : '') + '">' +
          avatarInner + '</span>' +
        '<div class="source-copy"><div class="source-row-top">' +
          '<span class="source-title">' + escapeHtml(s.chatName || s.senderName) + '</span>' +
          '<time>' + escapeHtml(formatTime(s.lastActivityAt)) + '</time>' +
        '</div>' +
        '<div class="source-row-top"><span class="source-preview">' +
          escapeHtml((hit && historyHit(hit)) || s.lastMessagePreview || '（无消息预览）') + '</span>' +
          (count ? '<span class="badge accent" aria-label="未读 ' + count + '">' + count + '</span>' : '') + pendingHtml +
        '</div>' +
        (flags.length ? '<div class="source-meta"><span>' + escapeHtml(flags.join(' · ')) + '</span></div>' : '') +
        '</div>' +
      '</button>';
    }).join('');

    listEl.querySelectorAll('.source-item').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.selectedSourceKey = btn.getAttribute('data-source-key') || '';
        /** 仅用户主动打开时标为已读，未读筛选中保留条目供明确处理。 */
        const selected = sources.find(item => item.sourceKey === state.selectedSourceKey);
        if (selected && unread(selected) && state.filter !== 'unread' && !state.search) void organize(selected, 'read');
        state.selectedDraftId = '';
        document.querySelector('.main').classList.add('reading');
        renderAll();
      });
    });
  }

  function buildBotOptionsHtml(selectedValue, includeGlobalOption) {
    /** 默认助理与候选项来自同一网关。 */
    const snap = state.snapshot;
    const defBot = (snap && snap.settings && snap.settings.defaultBotName) || '钉钉对外助理';
    const names = new Set([defBot]);
    (state.orcaBots || []).forEach((b) => { if (b && b.name) names.add(b.name); });
    if (selectedValue) names.add(selectedValue);
    let html = '';
    if (includeGlobalOption) {
      html += '<option value="">跟随规则或全局默认</option>';
    }
    Array.from(names).forEach((name) => {
      /** 保留已选助理，避免列表刷新后错误指向首项。 */
      const sel = name === selectedValue ? ' selected' : '';
      html += '<option value="' + escapeHtml(name) + '"' + sel + '>' + escapeHtml(name) + '</option>';
    });
    return html;
  }

  /**
   * @param source 当前会话。
   * @returns 可比较的三项覆盖设置，不包括消息和轮次。
   */
  function sourcePolicy(source) {
    return JSON.stringify([source.botNameOverride, source.replyModeOverride, source.confidenceThresholdOverride]);
  }

  /** 打开独立的会话设置表单，仅用户打开时初始化。@param source 操作目标。 */
  function openDetails(source) {
    /** 打开时的快照，用来展示绑定和诊断信息。 */
    const snap = state.snapshot;
    $('detailBackdrop').classList.add('open');
    $('sourceDetails').dataset.key = source.sourceKey;
    $('sourceDetails').scrollTop = 0;
    /** MCP 操作始终指向已保存的绑定，不使用编辑中的选项。 */
    const boundBot = effectiveBotForSource(source);
    /** 当前绑定助理的工具检测结果。 */
    const mcpInfo = (snap.botMcpStatus || {})[boundBot];
    /** 检测状态仅在详情内显示。 */
    const mcpBadge = mcpInfo
      ? (mcpInfo.mounted
          ? '<span class="badge success">MCP 已挂载</span>'
          : '<span class="badge warning">MCP 未挂载</span>')
      : '<span class="badge">MCP 未检测</span>';

    /** 以来源键恢复尚未保存的规则，避免切换会话串用。 */
    const pending = state.sourceEdits.get(source.sourceKey);
    /** 回复模式留空表示沿用来源匹配规则。 */
    const curMode = pending ? pending.mode : source.replyModeOverride || '';
    /** 阈值以百分数展示，保留尚未提交的空值。 */
    const curThresholdPct = pending ? pending.threshold : source.confidenceThresholdOverride != null
      ? Math.round(source.confidenceThresholdOverride * 100)
      : '';

    /** 轮次达到上限前在详情内提示。 */
    const maxTurns = (snap.settings && snap.settings.maxTurnsPerChat) || 0;
    /** 会话映射仅供诊断，未生成时显示空态。 */
    const sessionBadge = source.session
      ? (() => {
          const turns = source.session.turnCount != null ? source.session.turnCount : 1;
          const warnCls = maxTurns > 0 && turns >= Math.ceil(maxTurns * 0.8) ? ' warning' : '';
          const shortId = String(source.session.chatId || '').slice(0, 8);
          return '<span class="badge' + warnCls + '">轮次 ' + turns + '/' + (maxTurns > 0 ? maxTurns : '∞') + ' · ' + escapeHtml(shortId) + '</span>';
        })()
      : '<span class="badge">未建会话</span>';

    $('sourceSettingsTitle').textContent = (source.chatName || source.senderName) + ' · 会话设置';
    $('sourceDetails').innerHTML =
      '<div class="conv-controls">' +
        '<label ><span>负责助理</span>' +
          '<select id="srcBotSelect">' + buildBotOptionsHtml(pending ? pending.bot : source.botNameOverride || '', true) + '</select>' +
        '</label>' +
        '<label ><span>回复模式</span>' +
          '<select id="srcModeSelect">' +
            '<option value=""' + (curMode === '' ? ' selected' : '') + '>跟随默认规则</option>' +
            '<option value="confidence_threshold"' + (curMode === 'confidence_threshold' ? ' selected' : '') + '>有把握时自动回复</option>' +
            '<option value="draft_only"' + (curMode === 'draft_only' ? ' selected' : '') + '>由我审核</option>' +
            '<option value="auto_reply"' + (curMode === 'auto_reply' ? ' selected' : '') + '>直接自动回复（不检查置信度）</option>' +
            '<option value="notify_only"' + (curMode === 'notify_only' ? ' selected' : '') + '>只通知，不回复</option>' +
          '</select>' +
        '</label>' +
        '<label id="thresholdField"><span>自动回复所需的最低置信度（%）</span>' +
          '<input id="srcThresholdInput" type="number" min="40" max="100" placeholder="沿用默认值" value="' + escapeHtml(curThresholdPct) + '"  />' +
        '</label>' +
        '<div class="btn-group"><button id="resetSrcCfgBtn">恢复默认</button><button class="primary" id="saveSrcCfgBtn">保存会话设置</button></div>' +
        '<small id="sourceDirty" role="status"></small>' +
      '</div>' +
      '<div class="conv-controls" style="margin-top:12px;border-top:1px solid var(--border);padding-top:12px;">' +
        '<details class="settings-fold"><summary>切换助理的历史会话</summary>' +
        '<div style="font-size:12px;color:var(--muted);">当前绑定：' + (source.session ? escapeHtml((source.session.title || '未命名会话') + ' · ' + source.session.botName + ' · ' + String(source.session.chatId || '').slice(0, 8)) : '暂无（下次消息将新建会话）') + '</div>' +
        '<label><span>选择历史或已有会话</span><select id="srcSessionSelect"><option value="">正在加载历史与未关闭会话…</option></select></label>' +
        '<div class="btn-group">' +
          '<button type="button" class="primary" id="rebindSessionBtn" disabled>重新绑定所选会话</button>' +
          '<button type="button" id="refreshSessionsBtn">刷新列表</button>' +
        '</div></details>' +
      '</div>' +
      '<details class="settings-fold"><summary>助理工具与运行状态</summary><div class="conv-header-top">' +
        '<div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">' +
          '<strong style="font-size:15px;">' + escapeHtml(source.chatName || source.senderName) + '</strong>' +
          '<span class="badge">' + escapeHtml(source.chatType === 'direct' ? '私聊' : '群聊') + '</span>' +
          sessionBadge +
          mcpBadge +
        '</div>' +
        '<div class="btn-group">' +
          '<span>工具操作对象 · ' + escapeHtml(boundBot) + '</span>' +
          '<button id="checkMcpBtn">检测 MCP</button>' +
          '<button id="attachMcpBtn" class="primary">一键挂载 MCP</button>' +
          '<button id="resetSessionBtn">开启新上下文</button>' +
        '</div>' +
      '</div>' +
      '<div id="currentPolicy" class="msg-text"></div></details>' +
      (() => {
        /** 当前联系人独立保存的备注和背景。 */
        const cp = (snap.qualityConfig && snap.qualityConfig.contactProfiles && snap.qualityConfig.contactProfiles[source.sourceKey]) || { group: '', tags: [], note: '', background: '' };
        return '<div class="conv-controls" style="margin-top:12px;border-top:1px solid var(--border);padding-top:12px;">' +
          '<details class="settings-fold"><summary>联系人备注与助理背景</summary><div class="conv-controls">' +
          '<label><span>分组</span><input id="srcCpGroup" type="text" placeholder="如：核心客户 / 内部团队" value="' + escapeHtml(cp.group || '') + '" /></label>' +
          '<label><span>标签（逗号分隔）</span><input id="srcCpTags" type="text" placeholder="VIP, 重要" value="' + escapeHtml((cp.tags || []).join('，')) + '" /></label>' +
          '<label><span>人工备注</span><input id="srcCpNote" type="text" placeholder="仅自己可见" value="' + escapeHtml(cp.note || '') + '" /></label>' +
          '<label><span>AI 背景提示（自动注入助理）</span><input id="srcCpBg" type="text" placeholder="如：对方关注交付排期" value="' + escapeHtml(cp.background || '') + '" /></label>' +
          '<div class="btn-group"><button type="button" class="primary" id="saveSrcContactBtn">保存联系人档案</button></div></div></details>' +
        '</div>';
      })();
    renderPolicy();
    /** 隐藏无关阈值，保留历史自定义值及未保存的输入。 */
    function syncThreshold() {
      $('thresholdField').hidden = ($('srcModeSelect').value || source.policy?.mode) !== 'confidence_threshold' && !$('srcThresholdInput').value;
    }
    syncThreshold();

    /** 记录当前表单值与编辑起点，实时推送不应覆盖本地规则。 */
    function rememberSettings() {
      syncThreshold();
      state.sourceEdits.set(source.sourceKey, {
        bot: $('srcBotSelect').value, mode: $('srcModeSelect').value,
        threshold: $('srcThresholdInput').value, base: pending?.base ?? sourcePolicy(source)
      });
      $('sourceDirty').textContent = '尚未保存 · 仅影响本会话';
    }
    for (const id of ['srcBotSelect', 'srcModeSelect', 'srcThresholdInput']) {
      $(id).oninput = $(id).onchange = rememberSettings;
    }
    if (pending) $('sourceDirty').textContent = '尚未保存 · 仅影响本会话';
    $('resetSrcCfgBtn').onclick = () => {
      $('srcBotSelect').value = $('srcModeSelect').value = $('srcThresholdInput').value = '';
      rememberSettings();
    };
    /** 只刷新发起请求时的会话，不干扰随后打开的其他会话。 */
    function refreshDetails() {
      renderAll();
      if ($('detailBackdrop').classList.contains('open') && $('sourceDetails').dataset.key === source.sourceKey) {
        openDetails(state.snapshot.sources.find((item) => item.sourceKey === source.sourceKey) || source);
      }
    }
    $('saveSrcContactBtn').onclick = async () => {
      try {
        const res = await apiPost('/api/quality/contact', {
          sourceKey: source.sourceKey,
          group: $('srcCpGroup')?.value || '',
          tags: $('srcCpTags')?.value || '',
          note: $('srcCpNote')?.value || '',
          background: $('srcCpBg')?.value || ''
        });
        state.snapshot = res.snapshot;
        showToast('联系人档案已保存');
        refreshDetails();
      } catch (err) { showToast(err.message, 'danger'); }
    };
    $('checkMcpBtn').onclick = async () => {
      try {
        const res = await apiPost('/api/bots/mcp-status', { botName: boundBot });
        state.snapshot = res.snapshot;
        showToast(res.status.mounted ? (boundBot + ' 已挂载 dingtalk-gateway MCP') : (boundBot + ' 尚未挂载 MCP'), res.status.mounted ? 'success' : 'warning');
        refreshDetails();
      } catch (err) { showToast(err.message, 'danger'); }
    };
    $('attachMcpBtn').onclick = async () => {
      try {
        const res = await apiPost('/api/bots/mcp-attach', { botName: boundBot });
        state.snapshot = res.snapshot;
        showToast(res.ok ? ('已为 ' + boundBot + ' 挂载单 Bot 隔离 MCP') : (res.error || '挂载失败'), res.ok ? 'success' : 'danger');
        refreshDetails();
      } catch (err) { showToast(err.message, 'danger'); }
    };
    $('resetSessionBtn').onclick = async () => {
      try {
        const res = await apiPost('/api/sources/reset-session', { sourceKey: source.sourceKey });
        state.snapshot = res.snapshot;
        showToast('已重置该来源 Orca 会话，旧会话已保留在下方列表可随时切回');
        refreshDetails();
      } catch (err) { showToast(err.message, 'danger'); }
    };
    const sessionChoices = new Map();
    function populateSessionSelect(historyList, botChats, botLabel, errText) {
      const sel = $('srcSessionSelect');
      const btn = $('rebindSessionBtn');
      if (!sel || $('sourceDetails').dataset.key !== source.sourceKey) return;
      sessionChoices.clear();
      const curChatId = source.session ? source.session.chatId : '';
      const opts = ['<option value="">请选择要重新绑定的会话…</option>'];
      const seen = new Set();
      if (Array.isArray(historyList) && historyList.length > 0) {
        opts.push('<optgroup label="本联系人历史会话">');
        for (const h of historyList) {
          if (!h || !h.chatId || seen.has(h.chatId)) continue;
          seen.add(h.chatId);
          sessionChoices.set(h.chatId, { chatId: h.chatId, botName: h.botName || botLabel, title: h.title || '', turnCount: h.turnCount ?? 1 });
          const isCur = h.chatId === curChatId;
          const label = (isCur ? '[当前] ' : '') + (h.title || '未命名会话') + ' · ' + (h.botName || botLabel) + ' · ' + h.chatId.slice(0, 8) + '（' + (h.turnCount ?? 1) + ' 轮）';
          opts.push('<option value="' + escapeHtml(h.chatId) + '"' + (isCur ? ' disabled' : '') + '>' + escapeHtml(label) + '</option>');
        }
        opts.push('</optgroup>');
      }
      const extraChats = (Array.isArray(botChats) ? botChats : []).filter((c) => c && c.chatId && !seen.has(c.chatId));
      if (extraChats.length > 0) {
        opts.push('<optgroup label="' + escapeHtml(botLabel) + ' 未关闭的 Orca 会话">');
        for (const c of extraChats) {
          seen.add(c.chatId);
          sessionChoices.set(c.chatId, { chatId: c.chatId, botName: botLabel, title: c.title || '', turnCount: 1 });
          const isCur = c.chatId === curChatId;
          const label = (isCur ? '[当前] ' : '') + (c.title || '未命名会话') + ' · ' + c.chatId.slice(0, 8) + (c.home ? ' [主会话]' : '');
          opts.push('<option value="' + escapeHtml(c.chatId) + '"' + (isCur ? ' disabled' : '') + '>' + escapeHtml(label) + '</option>');
        }
        opts.push('</optgroup>');
      }
      if (sessionChoices.size === 0) {
        opts.length = 0;
        opts.push('<option value="">' + escapeHtml(errText ? ('读取失败：' + errText) : '暂无可切换的历史或未关闭会话') + '</option>');
      }
      sel.innerHTML = opts.join('');
      if (btn) btn.disabled = !sel.value;
    }
    populateSessionSelect(source.sessionHistory || [], [], boundBot, '');
    async function loadSessionCandidates() {
      try {
        const res = await apiPost('/api/sources/sessions', { sourceKey: source.sourceKey, botName: boundBot });
        populateSessionSelect(res.history || source.sessionHistory || [], res.botChats || [], res.botName || boundBot, res.error || '');
      } catch (err) {
        populateSessionSelect(source.sessionHistory || [], [], boundBot, err.message);
      }
    }
    /** 首次展开历史会话时才查询 Orca 的活跃会话。 */
    function loadOnOpen() {
      if (!this.open) return;
      this.removeEventListener('toggle', loadOnOpen);
      void loadSessionCandidates();
    }
    $('srcSessionSelect').closest('details').addEventListener('toggle', loadOnOpen);
    if ($('srcSessionSelect')) {
      $('srcSessionSelect').onchange = (ev) => {
        ev.stopPropagation();
        if ($('rebindSessionBtn')) $('rebindSessionBtn').disabled = !$('srcSessionSelect').value;
      };
    }
    if ($('refreshSessionsBtn')) {
      $('refreshSessionsBtn').onclick = () => { void loadSessionCandidates(); };
    }
    if ($('rebindSessionBtn')) {
      $('rebindSessionBtn').onclick = async () => {
        const chatId = $('srcSessionSelect')?.value || '';
        const picked = sessionChoices.get(chatId);
        if (!chatId || !picked) return;
        try {
          const res = await apiPost('/api/sources/rebind', {
            sourceKey: source.sourceKey,
            chatId: picked.chatId,
            botName: picked.botName,
            title: picked.title,
            turnCount: picked.turnCount
          });
          state.snapshot = res.snapshot;
          showToast('已重新绑定至历史会话：' + (picked.title || picked.chatId.slice(0, 8)));
          refreshDetails();
        } catch (err) { showToast(err.message, 'danger'); }
      };
    }
    $('saveSrcCfgBtn').onclick = async () => {
      try {
        if (!$('srcThresholdInput').reportValidity()) return;
        /** 防止另一个窗口先修改配置后被旧表单静默覆盖。 */
        const latest = state.snapshot.sources.find((s) => s.sourceKey === source.sourceKey);
        if (!latest) throw new Error('当前会话已不可用');
        if (sourcePolicy(latest) !== (pending?.base ?? sourcePolicy(source))) {
          if (!window.confirm('此会话设置已在其他地方变更。仍要覆盖吗？')) return;
        }
        const botVal = $('srcBotSelect').value;
        const modeVal = $('srcModeSelect').value;
        const thRaw = $('srcThresholdInput').value.trim();
        const payload = {
          sourceKey: source.sourceKey,
          botNameOverride: botVal || null,
          replyModeOverride: modeVal || null,
          confidenceThresholdOverride: thRaw ? Math.min(100, Math.max(40, Number(thRaw))) / 100 : null
        };
        /** 保存期间仍可切换详情或继续修改，只清理实际提交的版本。 */
        const submitted = state.sourceEdits.get(source.sourceKey);
        const res = await apiPost('/api/sources/config', payload);
        state.snapshot = res.snapshot;
        if (state.sourceEdits.get(source.sourceKey) === submitted) {
          state.sourceEdits.delete(source.sourceKey);
          if ($('sourceDetails').dataset.key === source.sourceKey) $('detailBackdrop').classList.remove('open');
        }
        showToast('会话设置已保存');
        renderAll();
      } catch (err) { showToast(err.message, 'danger'); }
    };

  }

  /** 显示所选会话的消息、审核状态及回复区。 */
  function renderConversation() {
    /** 本次渲染使用的消息快照。 */
    const snap = state.snapshot;
    /** 当前会话名称及详情入口。 */
    const headerEl = $('convHeader');
    /** 承载消息和图片预览的滚动区域。 */
    const streamEl = $('convStream');
    if (!snap) return;

    /** 依据稳定来源键选中会话，不依赖搜索结果下标。 */
    const source = (snap.sources || []).find((s) => s.sourceKey === state.selectedSourceKey) || null;
    if (state.quoteTarget && state.quoteTarget.sourceKey !== source?.sourceKey) state.quoteTarget = null;
    if (!source) {
      headerEl.innerHTML = '<div class="conv-header-top"><strong>未选择消息来源</strong></div>';
      streamEl.innerHTML = '<div class="empty">选择左侧来源查看消息流与 Bot 建议回复。</div>';
      streamEl.dataset.key = '';
      if (state.review) {
        headerEl.textContent = state.selectedDraftId ? '历史会话' : '待审';
        streamEl.textContent = state.selectedDraftId ? '原会话已不在最近列表中，请核对下方原消息。' : '全部处理完毕';
      }
      renderComposer(null);
      return;
    }

    /** 会话标题只展示已保存的绑定与联系人摘要，技术操作放在详情中。 */
    const bot = effectiveBotForSource(source) || '未分配';
    const cp = snap.qualityConfig?.contactProfiles?.[source.sourceKey];
    const cpMeta = cp
      ? [cp.group ? '<span class="badge">' + escapeHtml(cp.group) + '</span>' : '',
         ...(cp.tags || []).map((t) => '<span class="badge accent">' + escapeHtml(t) + '</span>'),
         cp.note ? '<span style="font-size:11px;color:var(--muted);">' + escapeHtml(cp.note) + '</span>' : ''
        ].filter(Boolean).join(' ')
      : '';
    /** 同一会话刷新时保留当前菜单，切换会话绝不继承接管操作。 */
    const openMenu = streamEl.dataset.key === source.sourceKey && headerEl.querySelector('details[open]')?.id;
    /** 计算当前会话的 AI 工作状态与阻止原因，让用户无需翻日志即可一目了然。 */
    const sp = snap.safetyPolicy || {};
    const sr = snap.safetyRuntime || { degraded: false };
    const lastMsg = (source.messages || []).at(-1);
    const aiTagText = snap.settings.aiTagOnUserFallback ? '已开启 AI 标识' : '未开启 AI 标识';
    let statusCls = 'ok';
    let statusText = 'AI 自动回复中 · ' + bot + ' · ' + aiTagText;
    let statusAction = '';
    if (sp.emergencyStop) {
      statusCls = 'danger';
      statusText = '紧急停止生效中 · 所有自动外发已暂停';
      statusAction = '<button type="button" class="danger" data-conv-op="emergency-off">解除紧急停止</button>';
    } else if (sr.degraded) {
      statusCls = 'danger';
      statusText = '安全中心已自动降级 · 当前仅生成待审草稿';
      statusAction = '<button type="button" class="primary" data-conv-op="open-safety">查看安全策略</button>';
    } else if (!snap.settings.autoReplyMasterSwitch) {
      statusCls = 'warn';
      statusText = '全局自动回复已关闭 · AI 回复将进入待审核队列';
      statusAction = '<button type="button" data-conv-op="open-autoreply">去开启</button>';
    } else if (source.policy?.until) {
      statusCls = 'warn';
      if (source.policy.until < 0) {
        statusText = '人工接管中 · 需你手动恢复 AI 回复';
      } else {
        const leftMin = Math.max(1, Math.ceil((source.policy.until - Date.now()) / 60000));
        statusText = '人工接管中 · 约 ' + leftMin + ' 分钟后恢复 AI 回复';
      }
      statusAction = '<button type="button" class="primary" data-conv-op="resume">立即恢复</button>';
    } else if (source.pendingDraftCount > 0) {
      statusCls = 'warn';
      statusText = '有 ' + source.pendingDraftCount + ' 条回复等待你审核';
      statusAction = '<button type="button" class="primary" data-conv-op="jump-review">查看草稿</button>';
    } else if (lastMsg?.deliveryState === 'failed') {
      statusCls = 'danger';
      statusText = '最近一次投递或发送异常';
      statusAction = '<button type="button" data-conv-op="jump-audit">查看操作记录</button>';
    } else if (!source.policy?.bot) {
      statusCls = '';
      statusText = source.chatType === 'group'
        ? '未分配助理 · 群聊默认仅回复 @我，普通群消息暂不自动回复'
        : '当前会话未分配助理 · 暂不自动回复';
      statusAction = '<button type="button" data-conv-op="open-rules">配置规则</button>';
    } else if (source.policy?.mode === 'draft_only') {
      statusCls = '';
      statusText = '当前会话设为「人工审核」· AI 仅生成草稿 · ' + bot;
      statusAction = '<button type="button" data-conv-op="open-detail">调整方式</button>';
    } else if (source.policy?.mode === 'notify_only') {
      statusCls = '';
      statusText = '当前会话设为「仅通知」· AI 不自动回复';
      statusAction = '<button type="button" data-conv-op="open-detail">调整方式</button>';
    }
    headerEl.innerHTML = '<div class="conv-header-top"><div><strong>' +
      escapeHtml(source.chatName || source.senderName) + '</strong><small>' +
      (source.chatType === 'direct' ? '私聊' : '群聊') + ' · ' + escapeHtml(bot) +
      (source.policy ? ' · ' + escapeHtml(source.policy.status) : '') +
      '</small>' + (cpMeta ? '<div style="display:flex;gap:5px;flex-wrap:wrap;margin-top:4px;align-items:center;">' + cpMeta + '</div>' : '') + '</div><section class="chat-tools">' +
      (source.policy?.until ? '<button id="resumeBtn">恢复 AI</button>' :
        '<details id="takeMenu" name="chat-actions"><summary class="take-action">暂停 AI</summary>' +
        '<div class="chat-menu"><p>暂停后，' + (source.chatType === 'group' ? '整个群' : '这个会话') +
        '的新消息仅提醒，不再自动回复。要暂停多久？</p>' +
        '<button data-duration="15m">暂停 15 分钟</button><button data-duration="1h">暂停 1 小时</button>' +
        '<button data-duration="today">暂停到今天结束</button><button data-duration="manual">一直暂停，由我手动恢复</button></div></details>') +
      '<details id="chatMenu" name="chat-actions"><summary class="dots" aria-label="更多会话操作" title="更多会话操作">⋯</summary>' +
      '<div class="chat-menu"><button id="detailBtn">会话设置</button>' +
      (unread(source) ? '<button data-organize="read">标为已读</button>' : '<button data-organize="unread">标为未读</button>') +
      (source.pinned ? '<button data-organize="unpin">取消置顶</button>' : '<button data-organize="pin">置顶会话</button>') +
      (source.muted ? '<button data-organize="unmute">恢复提醒</button>' : '<button data-organize="mute">消息免打扰</button>') +
      (source.archived ? '<button data-organize="restore">移出归档</button>' : '<button data-organize="archive">归档会话</button>') +
      '</div></details></section></div>' +
      '<div class="conv-status-bar ' + statusCls + '"><span class="conv-status-main"><span class="conv-status-dot"></span><span>' +
      escapeHtml(statusText) + '</span></span>' + statusAction + '</div>';
    if (openMenu && $(openMenu)) $(openMenu).open = true;
    /** 仅操作当前标题所属会话。@param duration 接管期限或恢复指令。 */
    async function changeTakeover(duration) {
      if (!duration) return;
      try {
        state.snapshot = (await apiPost('/api/sources/takeover', {sourceKey: source.sourceKey, duration})).snapshot;
        showToast(duration === 'resume' ? '已恢复 AI 自动回复策略，不补发历史消息' : '已暂停该会话的 AI 回复');
      } catch (err) { showToast(err.message, 'danger'); }
      renderAll();
    }
    if ($('resumeBtn')) $('resumeBtn').onclick = () => changeTakeover('resume');
    headerEl.querySelectorAll('[data-conv-op]').forEach((btn) => {
      btn.onclick = async () => {
        const op = btn.dataset.convOp;
        if (op === 'resume') void changeTakeover('resume');
        else if (op === 'open-detail') openDetails(source);
        else if (op === 'open-autoreply') openSettingsPage('autoreply');
        else if (op === 'open-rules') { closeExtView(); manage('rules'); }
        else if (op === 'open-safety') { extState.safetyTab = 'policy'; openExtView('safety'); }
        else if (op === 'jump-review') jumpToReview();
        else if (op === 'jump-audit') { extState.auditFilter = 'errors'; openExtView('audit'); }
        else if (op === 'emergency-off') {
          try {
            const res = await apiPost('/api/safety/emergency-stop', { enabled: false });
            state.snapshot = res.snapshot;
            showToast('紧急停止已解除');
            renderAll();
          } catch (err) { showToast(err.message, 'danger'); }
        }
      };
    });
    headerEl.querySelectorAll('.chat-menu button').forEach(button => {
      button.onclick = () => {
        button.closest('details').open = false;
        if (button.dataset.duration) void changeTakeover(button.dataset.duration);
        else if (button.dataset.organize) void organize(source, button.dataset.organize);
        else if (button.id === 'detailBtn') openDetails(source);
      };
    });
    /** 阅读历史时不随推送跳到底部，切换来源或接近底部才跟随新消息。 */
    const follow = streamEl.dataset.key !== source.sourceKey ||
      streamEl.scrollHeight - streamEl.clientHeight - streamEl.scrollTop < 48;
    streamEl.dataset.key = source.sourceKey;
    /** 来源历史按接收时间排列。 */
    const msgs = source.messages || [];
    if (msgs.length === 0) {
      streamEl.innerHTML = '<div class="empty">该来源暂无历史消息。</div>';
    } else {
      /** 用稳定 ID 匹配已缓存的单聊头像，不能把群拼图当作个人头像。 */
      const portraits = new Map(snap.sources.filter(s => s.chatType === 'direct' && s.senderOpenDingTalkId && s.avatarUrl)
        .map(s => [s.senderOpenDingTalkId, s.avatarUrl]));
      /** 渲染身份头像。@param name 显示名 @param url 已缓存图片 @returns 已转义头像标记。 */
      function face(name, url) {
        return '<span class="avatar chat-face" title="' + escapeHtml(name) + '">' +
          (url ? '<img alt="" referrerpolicy="no-referrer" src="' + escapeHtml(url) + '">' :
            escapeHtml(Array.from(name || '人').slice(-2).join(''))) + '</span>';
      }
      /** 人工回复使用本人的身份标记，避免误用助理头像。 */
      const myFace = face('我', portraits.get(snap.selfIdentity?.openDingTalkId));
      streamEl.innerHTML = msgs.map((m) => {
        const mediaHtml = (m.media && m.media.length > 0)
          ? '<div class="media-strip">' + m.media.map((att) => {
              if (att.kind === 'file') return '<button data-file="' + escapeHtml(att.mediaId) + '" data-record="' +
                escapeHtml(m.id) + '">下载附件 · ' + escapeHtml(att.fileName) + '</button>';
              if (att.failed || !att.url) {
                return '<span class="badge danger">图片下载失败：' + escapeHtml(att.error || '已忽略') + '</span>';
              }
              return '<img class="media-thumb" src="' + escapeHtml(att.url) + '" alt="' + escapeHtml(att.fileName) + '" data-preview-src="' + escapeHtml(att.url) + '" />';
            }).join('') + '</div>'
          : '';

        let replyHtml = '';
        if (m.suggestedReply || m.sentReply || m.status || m.decision || m.deliveryState) {
          const sm = statusMeta(m.status);
          const confHtml = typeof m.confidence === 'number'
            ? '<span class="badge accent">置信度 ' + Math.round(m.confidence * 100) + '%</span>'
            : '';
          const chanHtml = m.deliveredBy
            ? '<span class="badge success">' + escapeHtml(m.deliveredBy) + '</span>'
            : '';
          const latencyHtml = m.latency
            ? '<span class="badge ' + latencyBadgeCls(m.latency.totalMs) + '">' + escapeHtml(formatLatencyText(m.latency)) + '</span>'
            : '';
          const reasonHtml = m.reason
            ? '<span class="badge warning">' + escapeHtml(m.reason) + '</span>'
            : '';
          const bodyText = m.sentReply || m.suggestedReply || '';
          const selectDraftBtn = m.draftId
            ? '<button class="ghost" data-pick-draft="' + escapeHtml(m.draftId) + '">审核回复</button>'
            : '';
          const kbRefsHtml = (m.knowledgeRefs && m.knowledgeRefs.length > 0)
            ? '<span class="badge accent">知识依据：' + escapeHtml(m.knowledgeRefs.join('、')) + '</span>'
            : '';
          const ruleNameHtml = m.ruleName
            ? '<span class="badge">规则：' + escapeHtml(m.ruleName) + '</span>'
            : '';
          const delivStateHtml = m.deliveryState === 'failed'
            ? '<span class="badge danger">发送失败</span>'
            : m.deliveryState === 'sending'
              ? '<span class="badge warning">发送中/倒计时</span>'
              : '';
          const recalledBadge = m.recalledAt ? '<span class="badge warning">已撤回</span>' : '';
          const readBadge = m.readStatus ? '<span class="badge">' + escapeHtml(m.readStatus.summary) + '</span>' : '';
          const canOperateSent = (m.status === 'auto_sent' || m.status === 'manual_sent') && !m.recalledAt && (m.sentMessageId || m.dryRun);
          const sentOpsHtml = canOperateSent
            ? '<button type="button" class="ghost" data-read-rec="' + escapeHtml(m.id) + '">查已读</button>' +
              '<button type="button" class="ghost" data-recall-rec="' + escapeHtml(m.id) + '">撤回</button>'
            : '';
          replyHtml =
            '<div class="reply-box status-' + escapeHtml(m.status || 'received') + (bodyText ? '' : ' log-only') + '">' +
              (bodyText ? (m.status === 'manual_sent' ? myFace : face('AI')) : '') +
              '<div class="reply-head">' +
                '<div class="btn-group">' +
                  (bodyText && m.botName ? '<span class="sender-label">' + escapeHtml(m.botName) + '</span>' : '') +
                  (m.status && !delivStateHtml && !recalledBadge && sm.label !== '已收到'
                    ? '<span class="badge ' + sm.cls + '">' + escapeHtml(sm.label) + '</span>' : '') +
                  delivStateHtml + recalledBadge + readBadge +
                '</div>' +
                '<div class="btn-group">' + sentOpsHtml + selectDraftBtn + '</div>' +
              '</div>' +
              (bodyText ? '<div class="msg-text">' + renderRichText(bodyText) + '</div>' : '') +
              (m.decision || reasonHtml || ruleNameHtml || kbRefsHtml || latencyHtml || confHtml || chanHtml
                ? '<details><summary>' + (delivStateHtml && m.deliveryState === 'failed' ? '查看失败详情' : '处理详情') +
                  '</summary><div class="msg-text">' + escapeHtml(m.decision || '') + '</div>' +
                  reasonHtml + ruleNameHtml + kbRefsHtml + confHtml + chanHtml + latencyHtml + '</details>' : '') +
            '</div>';
        }

        /** 引用仅支持有真实来源的普通文本通道，演练沿用本地记录。 */
        const canQuote = source.policy?.manualKey && !state.review && m.messageId && m.senderOpenDingTalkId &&
          !m.messageId.startsWith('sync-') && (msgs.at(-1)?.dryRun || ['user', 'dws_user'].includes(source.policy.manualMode));
        /** 引用与收藏始终跟随收到的原消息。 */
        const actionBarHtml = '<div class="msg-actions">' +
          (canQuote ? '<button type="button" data-quote-mid="' + escapeHtml(m.messageId) +
            '" title="引用回复这条消息">↩ 引用回复</button>' : '') +
          '<button type="button" class="' + (m.starred ? 'on' : '') + '" data-star-mid="' + escapeHtml(m.messageId) + '">' +
          (m.starred ? '★ 已收藏' : '☆ 收藏') + '</button></div>';
        /** 评价仅对应助理生成的内容。 */
        const feedbackHtml = m.suggestedReply || m.sentReply
          ? '<div class="msg-actions reply-feedback">' +
            '<button type="button" class="' + (m.feedback === 'up' ? 'on' : '') + '" data-fb-mid="' + escapeHtml(m.messageId) + '" data-fb-rate="up">有帮助</button>' +
            '<button type="button" class="' + (m.feedback === 'down' ? 'on' : '') + '" data-fb-mid="' + escapeHtml(m.messageId) + '" data-fb-rate="down">待改进</button></div>' : '';

        return '<article class="msg-card' + (historyHit(m) ? ' hit' : '') + '">' +
          face(m.senderName, source.chatType === 'direct' ? source.avatarUrl : portraits.get(m.senderOpenDingTalkId)) +
          '<div class="msg-head">' +
            (m.unread ? '<span class="unread-dot" title="未读" aria-label="未读">●</span>' : '') +
            '<span class="msg-sender">' + escapeHtml(m.senderName) + '</span>' +
            '<span>' + escapeHtml(formatTime(m.receivedAt)) + '</span>' +
          '</div>' +
          '<div class="msg-text">' + renderRichText(m.text) + '</div>' +
          mediaHtml +
          actionBarHtml +
          replyHtml + feedbackHtml +
          (m.manualReplies || []).map((reply, mIdx) => {
            const canOp = !reply.recalledAt && (reply.sentMessageId || reply.via === 'dry_run');
            /** 人工回复挂在最新记录下，引用内容按原始消息 ID 回查。 */
            const original = reply.quotedMessageId && msgs.find(item => item.messageId === reply.quotedMessageId);
            return '<div class="reply-box">' + myFace + '<div class="reply-head"><strong>' +
              (reply.via === 'dry_run' ? '人工演练' : '人工已发') +
              ' · ' + escapeHtml(formatTime(reply.at)) +
              (reply.recalledAt ? ' <span class="badge warning">已撤回</span>' : '') +
              (reply.readStatus ? ' <span class="badge">' + escapeHtml(reply.readStatus.summary) + '</span>' : '') +
              '</strong>' +
              (canOp ? '<div class="btn-group"><button type="button" class="ghost" data-read-rec="' + escapeHtml(m.id) + '" data-midx="' + mIdx + '">查已读</button><button type="button" class="ghost" data-recall-rec="' + escapeHtml(m.id) + '" data-midx="' + mIdx + '">撤回</button></div>' : '') +
              '</div>' + (reply.quotedMessageId ? '<div class="rich-quote">' +
                (original ? escapeHtml(original.senderName + '：' + (original.text || '[附件]').slice(0, 100)) : '原消息已不在当前记录中') + '</div>' : '') +
              '<div class="msg-text">' + renderRichText(reply.text) + '</div></div>';
          }).join('') +
        '</article>';
      }).join('');

      streamEl.querySelectorAll('[data-quote-mid]').forEach((btn) => {
        btn.onclick = () => {
          if (state.submitting.has('manual.' + source.sourceKey)) return;
          state.quoteTarget = { sourceKey: source.sourceKey, messageId: btn.dataset.quoteMid };
          renderManual(source);
          if ($('manualText')) $('manualText').focus();

        };
      });

      streamEl.querySelectorAll('[data-recall-rec]').forEach((btn) => {
        btn.onclick = async () => {
          if (!window.confirm('确认撤回这条已发出的钉钉消息？')) return;
          const payload = { sourceKey: source.sourceKey, recordId: btn.dataset.recallRec || '' };
          if (btn.dataset.midx !== undefined) payload.manualIndex = Number(btn.dataset.midx);
          try {
            const res = await apiPost('/api/sources/recall', payload);
            state.snapshot = res.snapshot;
            showToast('消息已撤回');
            renderAll();
          } catch (err) { showToast(err.message, 'danger'); }
        };
      });

      streamEl.querySelectorAll('[data-read-rec]').forEach((btn) => {
        btn.onclick = async () => {
          const payload = { sourceKey: source.sourceKey, recordId: btn.dataset.readRec || '' };
          if (btn.dataset.midx !== undefined) payload.manualIndex = Number(btn.dataset.midx);
          try {
            const res = await apiPost('/api/sources/read-status', payload);
            state.snapshot = res.snapshot;
            showToast('已读状态：' + (res.readStatus?.summary || '已更新'));
            renderAll();
          } catch (err) { showToast(err.message, 'danger'); }
        };
      });

      streamEl.querySelectorAll('[data-star-mid]').forEach(btn => {
        btn.onclick = async () => {
          try {
            const res = await apiPost('/api/messages/star', { sourceKey: source.sourceKey, messageId: btn.dataset.starMid });
            state.snapshot = res.snapshot;
            showToast(res.starred ? '已加入收藏夹' : '已取消收藏');
            renderAll();
          } catch (err) { showToast(err.message, 'danger'); }
        };
      });

      streamEl.querySelectorAll('[data-fb-mid]').forEach(btn => {
        btn.onclick = async () => {
          try {
            const res = await apiPost('/api/quality/feedback', {
              sourceKey: source.sourceKey,
              messageId: btn.dataset.fbMid,
              rating: btn.dataset.fbRate
            });
            state.snapshot = res.snapshot;
            showToast('评价已记录');
            renderAll();
          } catch (err) { showToast(err.message, 'danger'); }
        };
      });

      streamEl.querySelectorAll('[data-file]').forEach(btn => {
        btn.onclick = async () => {
          btn.disabled = true;
          try {
            /** 文件由 Worker 根据原记录下载，浏览器只取回本机资源。 */
            const file = await apiPost('/api/sources/attachment', {sourceKey:source.sourceKey, id:btn.dataset.record, mediaId:btn.dataset.file});
            /** 下载链接不在新标签打开附件内容。 */
            const link = document.createElement('a');
            link.href = file.url;
            link.download = btn.textContent.slice('下载附件 · '.length) || '附件';
            link.click();
          } catch (err) { showToast(err.message, 'danger'); }
          finally { btn.disabled = false; }
        };
      });
      streamEl.querySelectorAll('[data-preview-src]').forEach((img) => {
        img.addEventListener('click', () => {
          $('lightboxImg').src = img.getAttribute('data-preview-src') || '';
          $('lightbox').classList.add('open');
        });
      });
      streamEl.querySelectorAll('[data-pick-draft]').forEach((btn) => {
        btn.addEventListener('click', () => {
          state.selectedDraftId = btn.getAttribute('data-pick-draft') || '';
          renderComposer(source);
          renderReviewAndDiagnostics();
        });
      });
      /** 改变搜索或切换会话时定位最近命中，实时推送不抢用户滚动位置。 */
      const searchKey = JSON.stringify([source.sourceKey, state.search, state.review]);
      /** 所有匹配记录均有边框，读者可上下查看。 */
      const hits = streamEl.querySelectorAll('.msg-card.hit');
      if (hits.length && streamEl.dataset.search !== searchKey) hits[hits.length - 1].scrollIntoView?.({block:'center'});
      else if (follow && !hits.length) streamEl.scrollTop = streamEl.scrollHeight;
      streamEl.dataset.search = searchKey;
    }

    renderComposer(source);
  }

  /** 按会话或草稿 ID 保存本机正文，存储不可用时保留内存编辑。@param key 编辑键。@param value 正文，null 表示删除。 */
  function saveEdit(key, value) {
    if (value === null) delete state.draftEditedMap[key];
    else state.draftEditedMap[key] = value;
    try {
      if (value === null) localStorage.removeItem('dg.edit.' + key);
      else localStorage.setItem('dg.edit.' + key, value);
    } catch {
      if (value !== null) showToast('浏览器未允许保存，关闭页面前请备份正文', 'danger');
    }
  }

  /** @param key 对应来源或草稿的编辑键。@returns 当前窗口编辑或上次保存的正文。 */
  function readEdit(key) {
    if (key in state.draftEditedMap) return state.draftEditedMap[key];
    try {
      /** 恢复后也跟踪该编辑，另一端处理完成时能够同步清理。 */
      const stored = localStorage.getItem('dg.edit.' + key);
      if (stored !== null) state.draftEditedMap[key] = stored;
      return stored;
    } catch { return null; }
  }

  /** 渲染常用回复话术快捷选择器，选中后直接追加到目标编辑框。 */
  function bindCannedPicker(selectId, targetTextarea, onInserted) {
    const picker = $(selectId);
    if (!picker) return;
    const list = (state.snapshot?.qualityConfig?.cannedReplies) || [];
    if (!list.length) {
      picker.style.display = 'none';
      return;
    }
    picker.style.display = '';
    picker.innerHTML = '<option value="">插入常用话术…</option>' + list.map((c, idx) =>
      '<option value="' + idx + '">' + escapeHtml(c.title) + '</option>'
    ).join('');
    picker.onchange = () => {
      const idx = Number(picker.value);
      if (!Number.isInteger(idx) || !list[idx]) return;
      const snippet = list[idx].content;
      targetTextarea.value = targetTextarea.value ? (targetTextarea.value.trimEnd() + '\\n' + snippet) : snippet;
      picker.value = '';
      targetTextarea.focus();
      onInserted();
    };
  }

  let draftSyncTimer = null;
  function scheduleDraftSync(draftId, text) {
    if (draftSyncTimer) clearTimeout(draftSyncTimer);
    draftSyncTimer = setTimeout(() => {
      void apiPost('/api/drafts/edit', { id: draftId, text }).catch(() => {});
    }, 450);
  }

  /** 在无待审稿的会话提供独立回复区。@param source 已选择的会话。 */
  function renderManual(source) {
    $('manualComposer').style.display = source?.policy?.manualKey ? 'flex' : 'none';
    if (!source?.policy?.manualKey) return;
    /** 每个会话独立保存，消息变化时保留正文，要求重新确认对象。 */
    const key = 'manual.' + source.sourceKey;
    /** 群聊明确显示本次将被提及的成员。 */
    const last = source.messages.at(-1);
    /** 身份取自服务端，不允许在发送请求中指定。 */
    const target = source.policy.manualLabel + ' → ' + (source.chatName || source.senderName) +
      (source.chatType === 'group' ? ' · 回复 ' + last.senderName : '');
    /** 每次刷新重新核对原文，避免历史截断后误发普通消息。 */
    const activeQuote = state.quoteTarget?.sourceKey === source.sourceKey
      ? source.messages.find(item => item.messageId === state.quoteTarget.messageId) : null;
    /** 预览与确认框共用相同的原文摘要。 */
    const quoteText = activeQuote ? activeQuote.senderName + '：' + (activeQuote.text || '[附件]').slice(0, 100) : '原消息已失效，请取消引用';
    $('manualTarget').textContent = target;
    $('quotePreview').hidden = !state.quoteTarget;
    $('quotePreview').innerHTML = state.quoteTarget
      ? '<span>引用回复 · ' + escapeHtml(quoteText) + '</span><button type="button" id="clearQuoteBtn" class="ghost">取消引用</button>' : '';
    if ($('clearQuoteBtn')) {
      $('clearQuoteBtn').disabled = state.submitting.has(key);
      $('clearQuoteBtn').onclick = () => { state.quoteTarget = null; renderManual(source); };
    }
    /** 仅在正文改变时写入，避免实时刷新移动光标。 */
    const input = $('manualText');
    /** 发送时锁定当前编辑，切换来源不影响其他回复。 */
    const busy = state.submitting.has(key);
    if (!state.manualImages) state.manualImages = new Map();
    const imgList = state.manualImages.get(source.sourceKey) || [];
    const renderImgQueue = () => {
      const box = $('manualImgQueue');
      if (!box) return;
      box.innerHTML = imgList.map((img, idx) =>
        '<div class="img-chip"><img src="' + escapeHtml(img.dataUrl) + '" alt="' + escapeHtml(img.name) + '" /><button type="button" data-rm-img="' + idx + '" title="移除">×</button></div>'
      ).join('');
      box.querySelectorAll('[data-rm-img]').forEach((btn) => {
        btn.onclick = () => {
          imgList.splice(Number(btn.dataset.rmImg), 1);
          state.manualImages.set(source.sourceKey, imgList);
          renderImgQueue();
          $('manualSend').disabled = busy || (!input.value.trim() && imgList.length === 0);
        };
      });
    };
    const addImageFiles = (files) => {
      for (const file of Array.from(files || [])) {
        if (!file.type.startsWith('image/')) continue;
        if (imgList.length >= 4) { showToast('单次最多附带 4 张图片', 'warning'); break; }
        const reader = new FileReader();
        reader.onload = () => {
          if (typeof reader.result === 'string' && imgList.length < 4) {
            imgList.push({ name: file.name || ('paste-' + Date.now() + '.png'), dataUrl: reader.result });
            state.manualImages.set(source.sourceKey, imgList);
            renderImgQueue();
            $('manualSend').disabled = busy || (!input.value.trim() && imgList.length === 0);
          }
        };
        reader.readAsDataURL(file);
      }
    };
    renderImgQueue();
    if ($('manualImgBtn')) $('manualImgBtn').onclick = () => $('manualImgInput')?.click();
    if ($('manualImgInput')) $('manualImgInput').onchange = (ev) => { addImageFiles(ev.target.files); ev.target.value = ''; };
    if ($('manualMdBtn')) {
      $('manualMdBtn').classList.toggle('active', !!state.manualMarkdown);
      $('manualMdBtn').onclick = () => {
        state.manualMarkdown = !state.manualMarkdown;
        $('manualMdBtn').classList.toggle('active', !!state.manualMarkdown);
      };
    }
    if (input.value !== (readEdit(key) ?? '')) input.value = readEdit(key) ?? '';
    input.disabled = busy;
    $('manualSendLabel').textContent = busy ? '处理中…' : last.dryRun ? '完成演练' : state.failed.has(key) ? '核对后重试' : '发送回复';
    $('manualSend').disabled = busy || (!input.value.trim() && imgList.length === 0);
    $('manualClear').disabled = busy;
    const onManualEdit = () => {
      saveEdit(key, input.value || null);
      $('manualSend').disabled = !input.value.trim() && imgList.length === 0;
    };
    input.oninput = onManualEdit;
    input.onpaste = (ev) => {
      const items = ev.clipboardData && ev.clipboardData.items ? Array.from(ev.clipboardData.items) : [];
      const imgs = items.filter((i) => i.type && i.type.startsWith('image/')).map((i) => i.getAsFile()).filter(Boolean);
      if (imgs.length > 0) {
        ev.preventDefault();
        addImageFiles(imgs);
      }
    };
    input.onkeydown = (ev) => {
      if ((ev.metaKey || ev.ctrlKey) && ev.key === 'Enter' && !$('manualSend').disabled) {
        ev.preventDefault();
        $('manualSend').click();
      }
    };
    bindCannedPicker('manualCannedPicker', input, onManualEdit);
    $('manualClear').onclick = () => {
      state.quoteTarget = null;
      saveEdit(key, null);
      state.manualImages.set(source.sourceKey, []);
      renderManual(source);
    };
    $('manualSend').onclick = async (event) => {
      if (event.detail > 1 || state.submitting.has(key) || (!input.value.trim() && imgList.length === 0)) return;
      /** 确认框内固定正文及收件人，避免推送改变实际提交内容。 */
      const text = input.value;
      const sendImgs = imgList.slice();
      if (state.quoteTarget && (!activeQuote || sendImgs.length || state.manualMarkdown)) {
        showToast(!activeQuote ? '原消息已失效，请取消引用' : '引用回复仅支持纯文本，请移除图片并关闭 MD，或取消引用', 'warning');
        return;
      }
      /** 在二次确认中明确展示引用目标。 */
      const summary = (activeQuote ? '引用 ' + quoteText + '\\n' : '') + (text || '') + (sendImgs.length > 0 ? ('\\n[附带 ' + sendImgs.length + ' 张图片]') : '');
      if (!window.confirm((state.failed.has(key) ? '请先核对钉钉，避免重复发送。' : '') + (last.dryRun ? '确认演练？' : '确认发送？') + '\\n' + target + '\\n' + summary)) return;
      state.submitting.add(key);
      renderManual(source);
      try {
        /** 仅发送二次确认中展示的原消息 ID。 */
        const quoteId = activeQuote?.messageId;
        state.snapshot = (await apiPost('/api/sources/reply', {
          sourceKey: source.sourceKey, manualKey: source.policy.manualKey, text,
          ...(sendImgs.length > 0 ? { images: sendImgs } : {}),
          ...(state.manualMarkdown ? { format: 'markdown' } : {}),
          ...(quoteId ? { quoteMessageId: quoteId } : {})
        })).snapshot;
        state.failed.delete(key);
        if (state.quoteTarget?.sourceKey === source.sourceKey) state.quoteTarget = null;
        state.manualImages.set(source.sourceKey, []);
        saveEdit(key, null);
        showToast(last.dryRun ? '演练完成，未外发' : (sendImgs.length > 0 ? '已发送图文至 ' + source.chatName : (quoteId ? '已引用回复至 ' + source.chatName : '已发送至 ' + source.chatName)));
      } catch (err) { state.failed.add(key); showToast(err.message, 'danger'); }
      finally { state.submitting.delete(key); renderAll(); }
    };
  }

  /** 改写只产生候选，用户采用后仍需手动发送。@param draft 待审记录。@param busy 正在发送或处理。 */
  function renderRewrite(draft, busy) {
    /** 保持不同草稿的修改要求相互隔离。 */
    const instruction = $('rewriteInstruction');
    if (instruction.dataset.id !== draft.id) {
      instruction.dataset.id = draft.id;
      instruction.value = '';
    }
    /** Worker 受理后等待异步回执。 */
    const waiting = draft.rewritingUntil > Date.now() || state.submitting.has('rewrite.' + draft.id);
    $('rewriteBtn').disabled = !!(busy || waiting);
    $('rewriteBtn').textContent = waiting ? '正在生成…' : '重新生成';
    $('candidate').textContent = draft.rewriteError || draft.candidate || '';
    $('candidate').hidden = !draft.rewriteError && !draft.candidate;
    $('adoptCandidate').hidden = !draft.candidate || !!draft.rewriteError;
    $('adoptCandidate').disabled = !!busy || waiting;
    $('adoptCandidate').onclick = () => {
      saveEdit(draft.id, draft.candidate);
      renderConversation();
      $('composerInput').focus();
    };
    $('rewriteBtn').onclick = async () => {
      if (busy || waiting || !$('composerInput').value.trim()) return;
      state.submitting.add('rewrite.' + draft.id);
      $('rewriteBtn').disabled = true;
      try {
        state.snapshot = (await apiPost('/api/drafts/rewrite', {
          id: draft.id, text: $('composerInput').value, instruction: instruction.value
        })).snapshot;
        showToast('已请求改写，原稿仍可编辑');
      } catch (err) { showToast(err.message, 'danger'); }
      finally { state.submitting.delete('rewrite.' + draft.id); renderAll(); }
    };
  }

  /** 按草稿 ID 绑定收件人和当前正文。@param source 当前来源，历史待审可没有来源。 */
  function renderComposer(source) {
    /** 只有旧草稿缺少来源键时才按会话 ID 匹配。 */
    const drafts = state.snapshot.drafts.filter((d) => source
      ? (d.sourceKey ? d.sourceKey === source.sourceKey : d.conversationId === source.conversationId)
      : state.review && d.id === state.selectedDraftId);
    /** 选中同一条草稿直到被处理，避免新消息抢占编辑器。 */
    const draft = drafts.find((d) => d.id === state.selectedDraftId) || drafts[0];
    $('composer').style.display = draft ? 'flex' : 'none';
    renderManual(!draft && !state.review ? source : null);
    if (!draft) return;
    state.selectedDraftId = draft.id;
    $('composerTitle').textContent = draft.botName + ' · 置信度 ' + Math.round(draft.confidence * 100) + '%';
    $('composerMeta').textContent = formatTime(draft.createdAt);
    $('deliveryTarget').textContent = (draft.deliveryLabel || draft.writeMode) + ' → ' +
      (draft.chatName || draft.conversationId) + (draft.eventType === 'direct' ? '' : ' · 回复 ' + draft.senderName);
    $('originalMessage').textContent = '原消息：' + draft.inboundText;
    $('composerReason').textContent = [draft.reviewWarning, draft.decision || draft.reason].filter(Boolean).join(' · ');
    /** 当前可见正文是唯一提交来源。 */
    const input = $('composerInput');
    /** 后端占用与本地在途请求均禁用编辑和重复提交。 */
    const busy = draft.sending || state.submitting.has(draft.id);
    /** 仅切换草稿或恢复原文时写入文本框，优先回读跨端同步正文。 */
    const text = readEdit(draft.id) ?? draft.editedText ?? draft.replyText;
    if (document.activeElement !== input && input.value !== text) input.value = text;
    input.disabled = !!busy;
    $('sendDraftBtn').textContent = busy ? '处理中…' : draft.dryRun ? '完成演练' : state.failed.has(draft.id) ? '核对后重试' : '发送';
    renderRewrite(draft, busy);
    $('discardDraftBtn').disabled = !!busy;
    $('restoreDraftBtn').disabled = !!busy;
    /** 输入时只更新当前草稿的操作状态。 */
    function updateActions() {
      $('restoreDraftBtn').hidden = input.value === draft.replyText;
      $('sendDraftBtn').disabled = !!busy || !input.value.trim();
    }
    updateActions();
    const onDraftInput = () => {
      saveEdit(draft.id, input.value);
      scheduleDraftSync(draft.id, input.value);
      updateActions();
    };
    input.oninput = onDraftInput;
    input.onkeydown = (ev) => {
      if ((ev.metaKey || ev.ctrlKey) && ev.key === 'Enter' && !$('sendDraftBtn').disabled) {
        ev.preventDefault();
        void submit(true);
      }
    };
    bindCannedPicker('draftCannedPicker', input, onDraftInput);
    $('restoreDraftBtn').onclick = () => {
      saveEdit(draft.id, null);
      scheduleDraftSync(draft.id, draft.replyText);
      input.value = draft.replyText;
      updateActions();
    };
    /** 外发或忽略当前草稿，失败保留编辑。@param send 是否发送。 */
    async function submit(send) {
      if (busy || state.submitting.has(draft.id) || (send && !input.value.trim())) return;
      /** 失败后只允许人工确认重试，网络错误可能发生在实际发送之后。 */
      const warning = [draft.reviewWarning, state.failed.has(draft.id) && '上次未确认成功，请先核对钉钉以免重复发送'].filter(Boolean).join(' · ');
      if (send && warning && !window.confirm(warning + '。请核对最新消息、正文和收件人。确认' + (draft.dryRun ? '完成演练？' : '发送至「' + draft.chatName + '」？'))) return;
      /** 在任何异步操作前锁定用户看到的正文及目标。 */
      const body = send ? { id: draft.id, text: input.value, reviewKey: draft.reviewKey } : { id: draft.id, reason: '人工忽略' };
      state.submitting.add(draft.id);
      renderComposer(source);
      try {
        /** 仅在后端确认后清理当前草稿。 */
        const res = await apiPost(send ? '/api/drafts/send' : '/api/drafts/discard', body);
        if (!res.ok) throw new Error(res.error || '处理失败');
        state.snapshot = res.snapshot;
        state.failed.delete(draft.id);
        saveEdit(draft.id, null);
        showToast(!send ? '已忽略' : draft.dryRun ? '演练完成，未外发' : '已发送至 ' + draft.chatName);
      } catch (err) {
        if (send) state.failed.add(draft.id);
        showToast(err.message, 'danger');
      } finally {
        state.submitting.delete(draft.id);
        renderAll();
      }
    }
    $('sendDraftBtn').onclick = (event) => { if (event.detail < 2) void submit(true); };
    $('discardDraftBtn').onclick = (event) => { if (event.detail < 2) void submit(false); };
  }

  /** 更新设置中的诊断信息和独立待审列表。 */
  function renderReviewAndDiagnostics() {
    /** 共享待审列表与会话映射的最新状态。 */
    const snap = state.snapshot;
    if (!snap) return;
    $('globalBotSelect').innerHTML = buildBotOptionsHtml(snap.settings.defaultBotName || '钉钉对外助理', false);
    if (!$('dryRunBackdrop').classList.contains('open')) {
      $('dryRunBotSelect').innerHTML = buildBotOptionsHtml(snap.settings.defaultBotName || '钉钉对外助理', false);
    }
    $('kvWriteMode').textContent = snap.settings.writePrimaryMode === 'bot_first' ? '机器人优先' : '我的钉钉账号';
    $('kvPort').textContent = snap.transport.loopbackPort ? ('127.0.0.1:' + snap.transport.loopbackPort) : '-';
    $('kvSelfIdentity').textContent = snap.selfIdentity
      ? ((snap.selfIdentity.userName || '-') + ' (' + (snap.selfIdentity.userId || '-') + ')')
      : '未解析';

    const maxTurns = (snap.settings && snap.settings.maxTurnsPerChat) || 0;
    const source = (snap.sources || []).find((s) => s.sourceKey === state.selectedSourceKey);
    $('kvSession').textContent = source && source.session
      ? (source.session.botName + ' / ' + String(source.session.chatId || '').slice(0, 8) + '（轮次 ' + (source.session.turnCount != null ? source.session.turnCount : 1) + '/' + (maxTurns > 0 ? maxTurns : '∞') + '）')
      : '未创建（将新建）';

    const latestLat = pickLatestLatency(snap);
    $('kvLatestLatency').textContent = latestLat ? formatLatencyText(latestLat) : '暂无记录';
    $('kvLatestLatency').title = latestLat ? formatLatencyText(latestLat) : '';

    const sessionsEl = $('sessionMappingsList');
    const sessions = snap.sessions || [];
    if (sessions.length === 0) {
      sessionsEl.innerHTML = '<div style="font-size:12px; color:var(--muted);">暂无活跃会话映射。</div>';
    } else {
      sessionsEl.innerHTML = sessions.map((sess) => {
        const turns = sess.turnCount != null ? sess.turnCount : 1;
        const warnCls = maxTurns > 0 && turns >= Math.ceil(maxTurns * 0.8) ? ' warning' : '';
        return '<div class="kv-row" style="align-items:center;">' +
          '<div style="min-width:0; flex:1;">' +
            '<div style="font-size:12px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">' + escapeHtml(sess.title || sess.conversationId) + '</div>' +
            '<div style="display:flex; gap:4px; align-items:center; flex-wrap:wrap;">' +
              '<span class="badge' + warnCls + '">轮次 ' + turns + '/' + (maxTurns > 0 ? maxTurns : '∞') + '</span>' +
              '<span style="font-size:11px; color:var(--muted); font-family:var(--mono);">' + escapeHtml(String(sess.chatId || '').slice(0, 8)) + '</span>' +
            '</div>' +
          '</div>' +
          '<button class="ghost" style="padding:2px 6px; font-size:11px;" data-reset-conv="' + escapeHtml(sess.conversationId) + '">重置</button>' +
        '</div>';
      }).join('');
      sessionsEl.querySelectorAll('[data-reset-conv]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          try {
            const convId = btn.getAttribute('data-reset-conv') || '';
            const res = await apiPost('/api/sessions/reset', { conversationId: convId });
            state.snapshot = res.snapshot;
            showToast('已重置该会话映射，下次消息将新建会话');
            renderAll();
          } catch (err) { showToast(err.message, 'danger'); }
        });
      });
    }

    const queueEl = $('pendingQueueList');
    const batchBar = document.querySelector('#reviewList .batch-actions');
    const allDrafts = snap.drafts || [];
    const drafts = allDrafts.filter((d) => {
      if (state.reviewFilter === 'blocked') return Boolean(d.blocked);
      if (state.reviewFilter === 'failed') return state.failed.has(d.id) || (d.reason || '').includes('失败');
      return true;
    });
    if (batchBar) batchBar.hidden = drafts.length === 0;
    if (drafts.length === 0) {
      let emptyHtml = '当前没有待审核的回复。';
      if (state.reviewFilter === 'blocked') {
        emptyHtml = '当前没有被风险拦截的回复。';
      } else if (state.reviewFilter === 'failed') {
        emptyHtml = '当前没有发送失败的草稿。<div style="margin-top:8px;font-size:12px;">历史投递或发送异常记录请在「操作记录」中查看。</div><div style="margin-top:10px;"><button type="button" id="emptyJumpAuditBtn">查看操作记录</button></div>';
      } else if (allDrafts.length > 0) {
        emptyHtml = '当前筛选下没有匹配的待审核回复。';
      }
      queueEl.innerHTML = '<div class="empty" style="padding:18px 14px;">' + emptyHtml + '</div>';
      if ($('emptyJumpAuditBtn')) {
        $('emptyJumpAuditBtn').onclick = () => { extState.auditFilter = 'errors'; openExtView('audit'); };
      }
      return;
    }
    queueEl.innerHTML = drafts.map((d) =>
      '<div class="draft-choice"><input type="checkbox" aria-label="选择草稿 ' + escapeHtml(d.chatName) +
        '" data-pick-id="' + escapeHtml(d.id) + '"' + (state.picked.has(d.id) ? ' checked' : '') +
        (d.sending || state.discarding ? ' disabled' : '') + ' /><button class="draft-mini' + (state.selectedDraftId === d.id ? ' active' : '') +
      '" data-jump-draft="' + escapeHtml(d.id) + '"><strong>' + escapeHtml(d.chatName) +
      '</strong><span class="source-preview">' + escapeHtml(d.inboundText) +
      '</span><span class="badge warning">' + escapeHtml(d.reviewWarning || d.reason) + '</span></button></div>'
    ).join('');
    queueEl.querySelectorAll('[data-pick-id]').forEach(box => {
      box.onchange = () => {
        if (box.checked) state.picked.add(box.dataset.pickId);
        else state.picked.delete(box.dataset.pickId);
        renderBatch();
      };
    });
    queueEl.querySelectorAll('.draft-mini').forEach((card) => {
      card.onclick = () => {
        state.selectedDraftId = card.dataset.jumpDraft;
        document.querySelector('.main').classList.add('reading');
        renderAll();
      };
    });
  }

  /** 按设置分组保护未保存的编辑，允许审批和审计继续刷新。 */
  function renderAdvancedDrawer() {
    /** 用于回填未编辑的配置组。 */
    const snap = state.snapshot;
    if (!snap) return;
    if (!$('saveChannelBtn').closest('.adv-card').dataset.dirty) {
      $('advWritePrimaryMode').value = snap.settings.writePrimaryMode || 'dws_user';
      $('advReadMode').value = snap.channelConfig.readMode || 'dws_only';
      $('advAllowFallback').checked = !!snap.settings.allowUserFallback;
      if (document.activeElement !== $('advDwsProfile')) {
        $('advDwsProfile').value = snap.channelConfig.dwsProfile || '';
      }
    }
    $('secretsStatusBox').innerHTML =
      '<span class="badge ' + (snap.secrets.hasRobotCode ? 'success' : '') + '">' +
        (snap.secrets.hasRobotCode ? ('robotCode: ' + escapeHtml(snap.secrets.robotCodePreview)) : 'robotCode 未配置') + '</span>' +
      '<span class="badge ' + (snap.secrets.hasClientId ? 'success' : '') + '">' +
        (snap.secrets.hasClientId ? ('clientId: ' + escapeHtml(snap.secrets.clientIdPreview)) : 'clientId 未配置') + '</span>' +
      '<span class="badge ' + (snap.secrets.hasClientSecret ? 'success' : '') + '">' +
        (snap.secrets.hasClientSecret ? 'clientSecret 已配置' : 'clientSecret 未配置') + '</span>';

    $('detectedDingBotsBox').innerHTML = (state.dingtalkBots || []).map((b) =>
      '<button type="button" data-fill-robot="' + escapeHtml(b.robotCode) + '">' +
        escapeHtml(b.name + ' (' + b.robotCode + ')') + '</button>'
    ).join('');
    $('detectedDingBotsBox').querySelectorAll('[data-fill-robot]').forEach((btn) => {
      btn.addEventListener('click', () => {
        $('advRobotCode').value = btn.getAttribute('data-fill-robot') || '';
        showToast('已填入 robotCode，请点击保存加密凭证');
      });
    });

    if (!$('saveDecisionCfgBtn').closest('.adv-card').dataset.dirty) {
      $('advDecisionEnabled').checked = !!snap.settings.decisionRelayEnabled;
      $('advDecisionTargetType').value = snap.channelConfig.decisionTargetType || 'group';
      if (document.activeElement !== $('advDecisionTarget')) {
        $('advDecisionTarget').value = snap.channelConfig.decisionTarget || '';
      }
      if (document.activeElement !== $('advApprovers')) {
        $('advApprovers').value = (snap.channelConfig.approverOpenDingTalkIds || []).join(', ');
      }
    }

    const decisions = snap.decisions || [];
    $('decisionsList').innerHTML = decisions.length === 0
      ? '<div style="font-size:12px; color:var(--muted);">暂无终端审批记录。</div>'
      : decisions.slice(0, 15).map((d) => {
          const actions = d.status === 'pending'
            ? '<div class="btn-group">' +
                '<button class="success" data-dec-code="' + escapeHtml(d.code) + '" data-dec-ans="y">放行 (y)</button>' +
                '<button class="danger" data-dec-code="' + escapeHtml(d.code) + '" data-dec-ans="n">拒绝 (n)</button>' +
              '</div>'
            : '<span class="badge">' + escapeHtml(d.status + (d.resolvedBy ? ' · ' + d.resolvedBy : '')) + '</span>';
          return '<div class="decision-card">' +
            '<div class="source-row-top"><strong>' + escapeHtml(d.code + ' · ' + d.agentTitle) + '</strong><span>' + escapeHtml(d.workspaceName) + '</span></div>' +
            '<div class="code-block">' + escapeHtml(d.snippet) + '</div>' +
            actions +
          '</div>';
        }).join('');

    $('decisionsList').querySelectorAll('[data-dec-code]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        try {
          const res = await apiPost('/api/decisions/resolve', {
            code: btn.getAttribute('data-dec-code'),
            answer: btn.getAttribute('data-dec-ans')
          });
          state.snapshot = res.snapshot;
          showToast(res.ok ? '终端审批裁决已发送' : (res.error || '裁决失败'), res.ok ? 'success' : 'warning');
          renderAll();
        } catch (err) { showToast(err.message, 'danger'); }
      });
    });

    if ($('advDeliveryWorktree') && document.activeElement !== $('advDeliveryWorktree')) {
      $('advDeliveryWorktree').value = snap.settings.deliveryWorktree || '';
    }
    if ($('advIgnoredSources') && document.activeElement !== $('advIgnoredSources')) {
      $('advIgnoredSources').value = snap.settings.ignoredNotificationSources || '';
    }
    if ($('deliverySetupNotice')) {
      $('deliverySetupNotice').hidden = !snap.deliverySetupHint;
      $('deliverySetupNotice').textContent = snap.deliverySetupHint || '';
    }
    if ($('deliverySetupBanner')) {
      $('deliverySetupBanner').hidden = !snap.deliverySetupHint;
      if ($('deliverySetupBannerText')) {
        $('deliverySetupBannerText').textContent = '新设备待配置：' + (snap.deliverySetupHint || '');
      }
    }
    if ($('advBlockCodeBlocks')) $('advBlockCodeBlocks').checked = !!snap.settings.blockCodeBlocks;
    if ($('advAiTag')) $('advAiTag').checked = !!snap.settings.aiTagOnUserFallback;
    if ($('advManualAiTag')) $('advManualAiTag').checked = !!snap.settings.aiTagOnManualReply;
    if ($('advSelfTakeover')) $('advSelfTakeover').checked = !!snap.settings.takeoverOnSelf;
    if ($('settingsAutoReplyToggle')) $('settingsAutoReplyToggle').checked = !!snap.settings.autoReplyMasterSwitch;
    if ($('qStyle') && document.activeElement !== $('qStyle')) {
      $('qStyle').value = snap.qualityConfig?.replyStyle || 'natural';
    }
    if ($('qCustomStyle') && document.activeElement !== $('qCustomStyle')) {
      $('qCustomStyle').value = snap.qualityConfig?.customStylePrompt || '';
    }

    if (!$('saveGuardrailBtn').closest('.adv-card').dataset.dirty) {
      if (document.activeElement !== $('advRateLimit')) {
        $('advRateLimit').value = String(snap.settings.rateLimitMaxPerMinute || 2);
      }
      if (document.activeElement !== $('advMergeWindow')) {
        $('advMergeWindow').value = String(snap.settings.mergeWindowMs ?? 600);
      }
      if (document.activeElement !== $('advDraftLifetime')) $('advDraftLifetime').value = String(snap.settings.draftLifetimeMinutes ?? 30);
      if (document.activeElement !== $('advMaxTurns')) {
        $('advMaxTurns').value = String(snap.settings.maxTurnsPerChat ?? 20);
      }
    }
  }

  ${managementScript}
  ${consoleViewsScript}

  /** 应用全局主题色与明暗外观模式，并同步本地缓存与设置面板选中态。 */
  function applyAppearance(accent, mode) {
    const safeAccent = ['blue', 'teal', 'indigo', 'amber', 'rose', 'slate'].includes(accent) ? accent : 'blue';
    const safeMode = ['system', 'light', 'dark'].includes(mode) ? mode : 'system';
    document.documentElement.dataset.accent = safeAccent;
    if (safeMode === 'system') delete document.documentElement.dataset.theme;
    else document.documentElement.dataset.theme = safeMode;
    try {
      localStorage.setItem('dg.themeAccent', safeAccent);
      localStorage.setItem('dg.themeMode', safeMode);
    } catch {}
    document.querySelectorAll('#themeSwatches .theme-swatch').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.accent === safeAccent);
      btn.setAttribute('aria-pressed', String(btn.dataset.accent === safeAccent));
    });
    document.querySelectorAll('#themeModes button[data-theme-mode]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.themeMode === safeMode);
      btn.setAttribute('aria-pressed', String(btn.dataset.themeMode === safeMode));
    });
  }
  try {
    applyAppearance(localStorage.getItem('dg.themeAccent') || 'blue', localStorage.getItem('dg.themeMode') || 'system');
  } catch {}

  /** 清理其他窗口已处理的草稿，再按列表、会话、设置顺序应用最新快照。 */
  function renderAll() {
    renderPolicy();
    if (!state.snapshot) return;
    applyAppearance(state.snapshot.settings?.themeAccent || 'blue', state.snapshot.settings?.themeMode || 'system');
    for (const id of Object.keys(state.draftEditedMap)) {
      if (!id.startsWith('manual.') && !state.snapshot.drafts.some((d) => d.id === id)) saveEdit(id, null);
    }
    renderTopbar();
    renderFilters();
    renderBatch();
    renderManagement();
    renderExtView();
    renderSourceList();
    renderConversation();
    renderReviewAndDiagnostics();
    renderAdvancedDrawer();
  }

  /** 统一维护左侧 4 项极简导航、顶栏自适应导航及面包屑高亮状态。 */
  function syncNavActive(activeId, subKey) {
    const crumbs = {
      inboxNav: '工作台 / <span class="crumb-strong">会话</span>',
      botsNav: '助理与规则 / <span class="crumb-strong">回复助理</span>',
      overviewNav: '概览与记录 / <span class="crumb-strong">数据概览</span>',
      openAdvancedBtn: '系统 / <span class="crumb-strong">设置</span>'
    };
    const subLabels = {
      'bots:mcp': '助理与规则 / <span class="crumb-strong">回复助理</span>',
      'rules:list': '助理与规则 / <span class="crumb-strong">回复规则</span>',
      'rules:policy': '助理与规则 / <span class="crumb-strong">安全策略</span>',
      'rules:replay': '助理与规则 / 回复规则 / <span class="crumb-strong">测试规则</span>',
      'rules:rollback': '助理与规则 / 回复规则 / <span class="crumb-strong">历史版本</span>',
      'overview:stats': '概览与记录 / <span class="crumb-strong">数据概览</span>',
      'overview:audit': '概览与记录 / <span class="crumb-strong">操作记录</span>'
    };
    for (const id of ['inboxNav', 'botsNav', 'overviewNav', 'openAdvancedBtn']) {
      if ($(id)) $(id).setAttribute('aria-pressed', String(id === activeId));
    }
    document.querySelectorAll('.mp-top-tab[data-top-nav]').forEach((btn) => {
      btn.setAttribute('aria-pressed', String(btn.dataset.topNav === activeId));
    });
    if ($('stageTitle')) {
      $('stageTitle').innerHTML = (subKey && subLabels[subKey]) || crumbs[activeId] || crumbs.inboxNav;
    }
    if ($('mpSubbar')) $('mpSubbar').classList.remove('visible');
  }

  /** 按二级键路由到目标子视图。@param subKey 如 rules:policy。 */
  function navigateSub(subKey) {
    if (!subKey) return;
    if (subKey === 'bots:mcp') { closeExtView(); manage('bots'); return; }
    if (subKey === 'rules:list') { closeExtView(); manage('rules'); return; }
    if (subKey === 'rules:policy') { extState.safetyTab = 'policy'; openExtView('safety'); return; }
    if (subKey === 'rules:replay') { extState.safetyTab = 'replay'; openExtView('safety'); return; }
    if (subKey === 'rules:rollback') { extState.safetyTab = 'rollback'; openExtView('safety'); return; }
    if (subKey === 'overview:audit') { extState.auditFilter = 'all'; openExtView('audit'); return; }
  }

  /** 切换设置主页面中的分类标签。@param cat 目标分类键。 */
  function switchSettingsTab(cat) {
    const target = cat || 'autoreply';
    document.querySelectorAll('.settings-nav-btn[data-settings-tab]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.settingsTab === target);
    });
    document.querySelectorAll('.settings-section[data-settings-cat]').forEach((sec) => {
      sec.classList.toggle('active', sec.dataset.settingsCat === target);
    });
    if ($('settingsContent')) $('settingsContent').scrollTop = 0;
  }

  /** 在主页面打开设置并定位到指定分类。@param cat 默认 autoreply。 */
  function openSettingsPage(cat) {
    extState.page = '';
    if ($('extView')) $('extView').classList.remove('open');
    if ($('management')) $('management').hidden = true;
    const mainEl = document.querySelector('.main');
    if (mainEl) {
      mainEl.hidden = true;
      mainEl.style.display = 'none';
    }
    if ($('settingsView')) $('settingsView').classList.add('open');
    syncNavActive('openAdvancedBtn');
    if ($('settingsSearch')) {
      $('settingsSearch').value = '';
      applySettingsSearch('');
    }
    switchSettingsTab(cat || 'autoreply');
  }

  /** 按关键字实时过滤设置项并高亮匹配分类。@param rawQuery 用户输入的搜索词。 */
  function applySettingsSearch(rawQuery) {
    const q = String(rawQuery || '').trim().toLowerCase();
    const shell = $('settingsShell');
    if (!shell) return;
    shell.classList.toggle('searching', Boolean(q));
    let anyMatch = false;
    document.querySelectorAll('.settings-section[data-settings-cat]').forEach((sec) => {
      if (!q) {
        sec.classList.remove('match');
        sec.querySelectorAll('[data-search-item]').forEach((card) => { card.hidden = false; });
        return;
      }
      const secHay = ((sec.dataset.search || '') + ' ' + (sec.textContent || '')).toLowerCase();
      let cardMatched = false;
      sec.querySelectorAll('[data-search-item]').forEach((card) => {
        const hay = ((card.dataset.searchItem || '') + ' ' + (card.textContent || '')).toLowerCase();
        const hit = hay.includes(q);
        card.hidden = !hit;
        if (hit) cardMatched = true;
      });
      const hitSec = cardMatched || secHay.includes(q);
      sec.classList.toggle('match', hitSec);
      if (hitSec) anyMatch = true;
    });
    if ($('settingsSearchEmpty')) $('settingsSearchEmpty').hidden = !q || anyMatch;
  }

  /** 应用并持久化 Magpie 侧栏/顶栏布局偏好。 */
  function applyNavMode(mode) {
    if (mode === 'top') document.documentElement.dataset.nav = 'top';
    else delete document.documentElement.dataset.nav;
    try { localStorage.setItem('dg.navMode', mode === 'top' ? 'top' : 'side'); } catch {}
  }
  try {
    if (localStorage.getItem('dg.navMode') === 'top') document.documentElement.dataset.nav = 'top';
  } catch {}

  /** 切换会话与待审列表，保留各自的搜索条件和编辑内容。@param review 是否进入待审视图。 */
  function selectView(review) {
    closeExtView();
    if ($('management')) $('management').hidden = true;
    if ($('settingsView')) $('settingsView').classList.remove('open');
    const mainEl = document.querySelector('.main');
    if (mainEl) {
      mainEl.hidden = false;
      mainEl.style.display = '';
    }
    state.review = false;
    if (review) state.filter = 'pending';
    syncNavActive('inboxNav');
    if ($('reviewList')) $('reviewList').hidden = true;
    if ($('inboxList')) $('inboxList').hidden = false;
    document.querySelector('.main').classList.remove('reading');
    renderAll();
  }

  /** 绑定全局控件，切换视图不写入网关配置。 */
  function bindGlobalEvents() {
    $('settingsView')?.addEventListener('input', (event) => {
      if (event.target.matches('[id^="adv"]:not([type="password"]):not(#advRobotCode):not(#advClientId):not(#advClientSecret)')) {
        const card = event.target.closest('.adv-card');
        if (card) card.dataset.dirty = 'true';
      }
    });
    document.addEventListener('click', event => {
      document.querySelectorAll('.chat-tools details[open]').forEach(menu => {
        if (!menu.contains(event.target)) menu.open = false;
      });
    });
    $('backToList').onclick = () => document.querySelector('.main').classList.remove('reading');
    $('inboxNav').onclick = () => selectView(false);
    $('closeDetailBtn').onclick = () => $('detailBackdrop').classList.remove('open');
    $('detailBackdrop').onclick = (e) => {
      if (e.target === $('detailBackdrop')) $('closeDetailBtn').click();
    };
    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      /** 优先退出当前会话菜单，焦点回到触发按钮。 */
      const menu = document.querySelector('.chat-tools details[open]');
      if (menu) {
        menu.open = false;
        menu.querySelector('summary').focus();
        return;
      }
      for (const id of ['lightbox', 'dryRunBackdrop', 'detailBackdrop']) {
        if ($(id)?.classList.contains('open')) { $(id).classList.remove('open'); break; }
      }
    });
    $('listeningToggle').addEventListener('change', async (e) => {
      try {
        const res = await apiPost('/api/listening', { enabled: e.target.checked });
        state.snapshot = res.snapshot;
        showToast(e.target.checked ? '已开启钉钉入站监听' : '已暂停钉钉入站监听');
        renderAll();
      } catch (err) { showToast(err.message, 'danger'); renderAll(); }
    });

    $('autoReplyToggle').addEventListener('change', async (e) => {
      try {
        const res = await apiPost('/api/auto-reply', { enabled: e.target.checked });
        state.snapshot = res.snapshot;
        showToast(e.target.checked ? '自动回复总闸已开启' : '自动回复总闸已关闭（全部转草稿）');
        renderAll();
      } catch (err) { showToast(err.message, 'danger'); renderAll(); }
    });

    $('globalThresholdSlider').addEventListener('input', (e) => {
      e.target.dataset.editing = 'true';
      $('globalThresholdVal').textContent = e.target.value + '%';
    });
    $('globalThresholdSlider').addEventListener('change', async (e) => {
      try {
        const val = Math.min(100, Math.max(40, Number(e.target.value))) / 100;
        const res = await apiPost('/api/settings', { defaultConfidenceThreshold: val });
        state.snapshot = res.snapshot;
        showToast('全局置信度阈值已更新为 ' + Math.round(val * 100) + '%');
        renderAll();
      } catch (err) { showToast(err.message, 'danger'); }
      finally { delete e.target.dataset.editing; renderTopbar(); }
    });

    $('globalBotSelect').addEventListener('change', async (e) => {
      try {
        const res = await apiPost('/api/settings', { defaultBotName: e.target.value });
        state.snapshot = res.snapshot;
        showToast('默认助理已更新为 ' + e.target.value);
        renderAll();
      } catch (err) { showToast(err.message, 'danger'); renderReviewAndDiagnostics(); }
    });

    $('refreshBotsBtn').addEventListener('click', async () => {
      try {
        const res = await apiPost('/api/bots/refresh', {});
        state.snapshot = res.snapshot;
        state.orcaBots = res.orcaBots || [];
        state.dingtalkBots = res.dingtalkBots || [];
        showToast('已刷新：Orca Bot ' + state.orcaBots.length + ' 个，钉钉机器人 ' + state.dingtalkBots.length + ' 个');
        renderAll();
      } catch (err) { showToast(err.message, 'danger'); }
    });

    $('reconnectBtn').addEventListener('click', async () => {
      try {
        const res = await apiPost('/api/reconnect', {});
        state.snapshot = res.snapshot;
        showToast('已触发通道重连');
        renderAll();
      } catch (err) { showToast(err.message, 'danger'); }
    });

    for (const [value,label] of Object.entries(ruleLabels.ruleMode)) $('modeFilter').add(new Option(label,value));
    $('assistantFilter').onchange = $('modeFilter').onchange = renderAll;
    $('ignoreSelected').onclick = ignoreSelected;
    $('pickAll').onclick = () => {
      if (state.picked.size) state.picked.clear();
      else for (const d of state.snapshot.drafts) if (!d.sending) state.picked.add(d.id);
      renderAll();
    };
    $('sourceSearch').addEventListener('input', (e) => {
      state.search = e.target.value || '';
      renderSourceList();
      renderConversation();
      renderReviewAndDiagnostics();
    });

    $('moreFilters').onclick = () => {
      $('advancedFilters').hidden = !$('advancedFilters').hidden;
      $('moreFilters').setAttribute('aria-expanded', String(!$('advancedFilters').hidden));
    };
    $('filterTabs').querySelectorAll('[data-filter], [data-type]').forEach((tab) => {
      tab.onclick = () => {
        if (tab.dataset.type) state.sourceType = state.sourceType === tab.dataset.type ? '' : tab.dataset.type;
        else state.filter = tab.dataset.filter;
        if (tab.closest('#advancedFilters') && !$('advancedFilters').hidden) $('moreFilters').click();
        renderFilters();
        renderSourceList();
        renderConversation();
        renderReviewAndDiagnostics();
      };
    });

    $('openDryRunBtn').addEventListener('click', () => $('dryRunBackdrop').classList.add('open'));
    $('closeDryRunBtn').addEventListener('click', () => $('dryRunBackdrop').classList.remove('open'));
    $('cancelDryRunBtn').addEventListener('click', () => $('dryRunBackdrop').classList.remove('open'));
    $('dryRunBackdrop').addEventListener('click', (e) => {
      if (e.target === $('dryRunBackdrop')) $('dryRunBackdrop').classList.remove('open');
    });
    $('submitDryRunBtn').addEventListener('click', async () => {
      const text = $('dryRunText').value.trim();
      if (!text) {
        showToast('请输入演练消息正文', 'warning');
        return;
      }
      const btn = $('submitDryRunBtn');
      btn.disabled = true;
      try {
        const res = await apiPost('/api/test/simulate-inbound', {
          senderName: $('dryRunSenderName').value.trim() || '演练测试用户',
          eventType: $('dryRunEventType').value,
          text,
          botName: $('dryRunBotSelect').value || undefined
        });
        state.snapshot = res.snapshot;
        if (res.sourceKey) state.selectedSourceKey = res.sourceKey;
        $('dryRunBackdrop').classList.remove('open');
        $('settingsView')?.classList.remove('open');
        selectView(false);
        showToast(
          res.delivered
            ? ('Dry-Run 演练已投递至 ' + (res.botName || 'Bot') + '（不会外发钉钉）')
            : ('Dry-Run 来源已入库，Bot 投递异常：' + (res.deliveryError || '未知错误')),
          res.delivered ? 'success' : 'warning'
        );
        renderAll();
      } catch (err) {
        showToast('演练发送失败：' + err.message, 'danger');
      } finally {
        btn.disabled = false;
      }
    });

    $('openAdvancedBtn').addEventListener('click', () => openSettingsPage('autoreply'));
    $('settingsSearch')?.addEventListener('input', (e) => applySettingsSearch(e.target.value));
    document.querySelectorAll('.settings-nav-btn[data-settings-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if ($('settingsSearch')) {
          $('settingsSearch').value = '';
          applySettingsSearch('');
        }
        switchSettingsTab(btn.dataset.settingsTab);
      });
    });
    document.querySelectorAll('[data-settings-jump]').forEach((btn) => {
      btn.addEventListener('click', () => {
        $('settingsView')?.classList.remove('open');
        navigateSub(btn.dataset.settingsJump);
      });
    });
    /** 简单开关即时保存，失败时自动恢复原值并提示原因。 */
    function bindInstantToggle(id, patchKey, onMsg, offMsg, endpoint) {
      const el = $(id);
      if (!el) return;
      el.addEventListener('change', async (e) => {
        const nextVal = e.target.checked;
        el.disabled = true;
        try {
          const res = endpoint
            ? await apiPost(endpoint, { enabled: nextVal })
            : await apiPost('/api/settings', { [patchKey]: nextVal });
          state.snapshot = res.snapshot;
          showToast(nextVal ? onMsg : offMsg);
          renderAll();
        } catch (err) {
          el.checked = !nextVal;
          showToast('保存失败：' + err.message, 'danger');
        } finally {
          el.disabled = false;
        }
      });
    }
    bindInstantToggle('settingsAutoReplyToggle', '', '自动回复已开启', '自动回复已关闭（全部转待审）', '/api/auto-reply');
    bindInstantToggle('advAiTag', 'aiTagOnUserFallback', '已开启：AI 自动回复将显示 AI 标识（不影响手动发送）', '已关闭：AI 自动回复不再显示 AI 标识');
    bindInstantToggle('advManualAiTag', 'aiTagOnManualReply', '已开启：人工回复也将显示 AI 标识', '已关闭：人工回复不显示 AI 标识');
    bindInstantToggle('advSelfTakeover', 'takeoverOnSelf', '已开启：你发言后将自动暂停 AI 回复 15 分钟', '已关闭：发言后不再自动暂停 AI 回复');
    bindInstantToggle('advBlockCodeBlocks', 'blockCodeBlocks', '已开启：检测到代码块将转入待审', '已关闭：允许直接发送代码块');
    $('lightbox').addEventListener('click', () => $('lightbox').classList.remove('open'));

    $('saveChannelBtn').addEventListener('click', async () => {
      try {
        const writePrimaryMode = $('advWritePrimaryMode').value;
        await apiPost('/api/settings', {
          writePrimaryMode,
          allowUserFallback: $('advAllowFallback').checked
        });
        const res = await apiPost('/api/channel-config', {
          readMode: $('advReadMode').value,
          defaultWriteMode: writePrimaryMode === 'bot_first' ? 'auto_bot' : 'dws_user',
          dwsProfile: $('advDwsProfile').value.trim()
        });
        state.snapshot = res.snapshot;
        delete $('saveChannelBtn').closest('.adv-card').dataset.dirty;
        showToast('读写模式与通道配置已保存');
        renderAll();
      } catch (err) { showToast(err.message, 'danger'); }
    });

    if ($('deliverySetupOpenBtn')) $('deliverySetupOpenBtn').addEventListener('click', () => openSettingsPage('account'));
    if ($('saveIgnoredSourcesBtn')) $('saveIgnoredSourcesBtn').addEventListener('click', async () => {
      try {
        const res = await apiPost('/api/settings', { ignoredNotificationSources: $('advIgnoredSources').value.trim() });
        state.snapshot = res.snapshot;
        showToast('通知来源过滤已保存');
        renderAll();
      } catch (err) { showToast(err.message, 'danger'); }
    });
    if ($('saveDeliveryWorktreeBtn')) $('saveDeliveryWorktreeBtn').addEventListener('click', async () => {
      try {
        const val = $('advDeliveryWorktree').value.trim();
        const res = await apiPost('/api/settings', { deliveryWorktree: val });
        state.snapshot = res.snapshot;
        showToast(val ? '投递工作区已保存' : '已恢复自动检测');
        renderAll();
      } catch (err) { showToast(err.message, 'danger'); }
    });

    $('detectDingBotsBtn').addEventListener('click', async () => {
      try {
        const res = await apiPost('/api/bots/refresh', { includeDingTalk: true });
        state.snapshot = res.snapshot;
        state.orcaBots = res.orcaBots || [];
        state.dingtalkBots = res.dingtalkBots || [];
        showToast('检测到 ' + state.dingtalkBots.length + ' 个本机钉钉机器人');
        renderAll();
      } catch (err) { showToast(err.message, 'danger'); }
    });

    $('saveSecretsBtn').addEventListener('click', async () => {
      try {
        const payload = {};
        const r = $('advRobotCode').value.trim();
        const cid = $('advClientId').value.trim();
        const sec = $('advClientSecret').value.trim();
        if (r) payload.robotCode = r;
        if (cid) payload.clientId = cid;
        if (sec) payload.clientSecret = sec;
        if (Object.keys(payload).length === 0) {
          showToast('请至少填写一项凭证后再保存', 'warning');
          return;
        }
        const res = await apiPost('/api/secrets', payload);
        state.snapshot = res.snapshot;
        $('advRobotCode').value = '';
        $('advClientId').value = '';
        $('advClientSecret').value = '';
        showToast('凭证已加密保存至 orca.secrets');
        renderAll();
      } catch (err) { showToast(err.message, 'danger'); }
    });

    $('saveDecisionCfgBtn').addEventListener('click', async () => {
      try {
        await apiPost('/api/settings', { decisionRelayEnabled: $('advDecisionEnabled').checked });
        const approvers = $('advApprovers').value.split(/[\\r\\n,，]+/).map((s) => s.trim()).filter(Boolean);
        const res = await apiPost('/api/channel-config', {
          decisionTargetType: $('advDecisionTargetType').value,
          decisionTarget: $('advDecisionTarget').value.trim(),
          approverOpenDingTalkIds: approvers
        });
        state.snapshot = res.snapshot;
        delete $('saveDecisionCfgBtn').closest('.adv-card').dataset.dirty;
        showToast('终端审批回流配置已保存');
        renderAll();
      } catch (err) { showToast(err.message, 'danger'); }
    });

    $('saveGuardrailBtn').addEventListener('click', async () => {
      try {
        if (!$('advDraftLifetime').reportValidity()) return;
        /** 与草稿有效期一并提交的轮次限制。 */
        const rawMaxTurns = Number($('advMaxTurns').value);
        const maxTurnsPerChat = Number.isFinite(rawMaxTurns)
          ? Math.min(500, Math.max(0, Math.round(rawMaxTurns)))
          : 20;
        const res = await apiPost('/api/settings', {
          draftLifetimeMinutes: Number($('advDraftLifetime').value),
          rateLimitMaxPerMinute: Math.min(60, Math.max(1, Number($('advRateLimit').value) || 2)),
          mergeWindowMs: Math.min(30000, Math.max(0, Number($('advMergeWindow').value) || 0)),
          maxTurnsPerChat
        });
        state.snapshot = res.snapshot;
        delete $('saveGuardrailBtn').closest('.adv-card').dataset.dirty;
        showToast('频率与草稿参数已保存');
        renderAll();
      } catch (err) { showToast(err.message, 'danger'); }
    });

    if ($('statusEmergencyBtn')) {
      $('statusEmergencyBtn').addEventListener('click', async () => {
        try {
          const next = !Boolean(state.snapshot?.safetyPolicy?.emergencyStop);
          const res = await apiPost('/api/safety/emergency-stop', { enabled: next });
          state.snapshot = res.snapshot;
          showToast(next ? '已开启紧急停止，暂停所有自动外发' : '已解除紧急停止');
          renderAll();
        } catch (err) { showToast(err.message, 'danger'); }
      });
    }

    document.querySelectorAll('[data-toggle-nav]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const isTop = document.documentElement.dataset.nav === 'top';
        applyNavMode(isTop ? 'side' : 'top');
      });
    });

    document.querySelectorAll('.mp-top-tab[data-top-nav]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const target = $(btn.dataset.topNav);
        if (target) target.click();
      });
    });

    document.querySelectorAll('[data-open-settings], #statusGwBtn').forEach((btn) => {
      btn.addEventListener('click', () => {
        openSettingsPage(btn.id === 'statusGwBtn' ? 'account' : 'autoreply');
      });
    });
    if ($('statusPendingBtn')) {
      $('statusPendingBtn').addEventListener('click', () => {
        jumpToReview();
      });
    }

    document.addEventListener('click', (event) => {
      const subBtn = event.target.closest('[data-sub-nav]');
      if (!subBtn) return;
      navigateSub(subBtn.dataset.subNav);
    });

    $('themeSwatches').addEventListener('click', async (event) => {
      const btn = event.target.closest('button[data-accent]');
      if (!btn) return;
      const accent = btn.dataset.accent;
      applyAppearance(accent, state.snapshot?.settings?.themeMode || 'system');
      try {
        const res = await apiPost('/api/settings', { themeAccent: accent });
        state.snapshot = res.snapshot;
        showToast('全局主题色已切换');
        renderAll();
      } catch (err) { showToast(err.message, 'danger'); }
    });

    $('themeModes').addEventListener('click', async (event) => {
      const btn = event.target.closest('button[data-theme-mode]');
      if (!btn) return;
      const mode = btn.dataset.themeMode;
      applyAppearance(state.snapshot?.settings?.themeAccent || 'blue', mode);
      try {
        const res = await apiPost('/api/settings', { themeMode: mode });
        state.snapshot = res.snapshot;
        showToast('外观模式已切换');
        renderAll();
      } catch (err) { showToast(err.message, 'danger'); }
    });
  }

  /** 当前页面只保留一个实时连接。 */
  let eventStream;
  let reconnectTimer = null;
  let reconnectDelay = 1500;
  /** 浏览器自动重试之外支持指数退避自动重连，认证失效需从 Orca 重新打开。 */
  function connectSse() {
    if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
    eventStream?.close();
    /** 忽略刚关闭的连接排队中的消息。 */
    const es = new EventSource('/api/events');
    eventStream = es;
    $('sseBadge').onclick = connectSse;
    es.addEventListener('open', () => {
      if (es !== eventStream) return;
      reconnectDelay = 1500;
      $('sseBadge').className = 'badge success';
      $('sseBadge').textContent = '实时同步';
    });
    es.addEventListener('snapshot', (ev) => {
      if (es !== eventStream) return;
      try {
        const payload = JSON.parse(ev.data);
        if (payload && payload.snapshot) {
          state.snapshot = payload.snapshot;
          if (Array.isArray(payload.orcaBots)) state.orcaBots = payload.orcaBots;
          if (Array.isArray(payload.dingtalkBots)) state.dingtalkBots = payload.dingtalkBots;
          renderAll();
        }
      } catch {
        // 忽略单帧解析异常
      }
    });
    es.addEventListener('error', () => {
      if (es !== eventStream) return;
      $('sseBadge').className = 'badge warning';
      if (es.readyState === 2) {
        $('sseBadge').textContent = '连接关闭 · 自动重连中';
        reconnectTimer = setTimeout(() => {
          reconnectDelay = Math.min(15000, Math.round(reconnectDelay * 1.6));
          connectSse();
        }, reconnectDelay);
      } else {
        $('sseBadge').textContent = '同步中断 · 立即重连';
      }
    });
  }

  /** 载入完整快照后清除页面关闭期间已处理的草稿，并绑定扩展视图与全局快捷键。 */
  async function init() {
    bindGlobalEvents();
    bindManagement();
    bindExtViews();
    document.addEventListener('keydown', (ev) => {
      if (ev.key === 'Escape') {
        closeExtView();
        return;
      }
      const tag = (document.activeElement && document.activeElement.tagName) || '';
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (ev.metaKey || ev.ctrlKey || ev.altKey) return;
      if (ev.key === '/' && $('sourceSearch')) {
        ev.preventDefault();
        $('sourceSearch').focus();
      } else if (ev.key === '1') {
        closeExtView();
        selectView(false);
      } else if (ev.key === '2') {
        closeExtView();
        selectView(true);
      } else if (ev.key === '3') {
        $('overviewNav')?.click();
      } else if (ev.key === '4') {
        $('botsNav')?.click();
      } else if (ev.key === '5') {
        $('rulesNav')?.click();
      } else if (ev.key === 'j' || ev.key === 'ArrowDown' || ev.key === 'k' || ev.key === 'ArrowUp') {
        const items = Array.from(document.querySelectorAll('#sourceList .source-item'));
        if (!items.length) return;
        ev.preventDefault();
        const curIdx = items.findIndex((el) => el.classList.contains('active'));
        const delta = (ev.key === 'j' || ev.key === 'ArrowDown') ? 1 : -1;
        const nextIdx = curIdx < 0 ? 0 : Math.min(items.length - 1, Math.max(0, curIdx + delta));
        items[nextIdx]?.click();
        items[nextIdx]?.scrollIntoView?.({ block: 'nearest' });
      } else if (ev.key === 'a') {
        const sendBtn = $('sendDraftBtn');
        if (sendBtn && !sendBtn.disabled && sendBtn.offsetParent !== null) {
          ev.preventDefault();
          sendBtn.focus();
          showToast('已聚焦「发送待审草稿」，按 Enter 确认发送');
        }
      } else if (ev.key === '?') {
        showToast('快捷键：/ 搜索 · j/k 或 ↑/↓ 切会话 · 1-5 切页面 · a 聚焦待审 · ⌘/Ctrl+Enter 发送 · Esc 返回');
      }
    });
    $('reviewFilterBar')?.addEventListener('click', (ev) => {
      const btn = ev.target.closest('[data-rfilter]');
      if (!btn) return;
      state.reviewFilter = btn.dataset.rfilter || 'all';
      $('reviewFilterBar').querySelectorAll('[data-rfilter]').forEach((b) =>
        b.classList.toggle('active', b === btn)
      );
      renderReviewAndDiagnostics();
    });
    try {
      /** 登录后的首份完整状态。 */
      const data = await apiGet('/api/state');
      try {
        for (const key of Object.keys(localStorage)) {
          if (key.startsWith('dg.edit.draft-') && !data.snapshot.drafts.some(d => 'dg.edit.' + d.id === key)) {
            localStorage.removeItem(key);
          }
        }
      } catch { /* 禁用本地存储时仍可使用当前窗口。 */ }
      state.snapshot = data.snapshot;
      state.orcaBots = data.orcaBots || [];
      state.dingtalkBots = data.dingtalkBots || [];
      renderAll();
    } catch (err) {
      showToast('初始化加载失败：' + err.message, 'danger');
    }
    connectSse();
  }

  init();
})();
</script>
</body>
</html>`
}
