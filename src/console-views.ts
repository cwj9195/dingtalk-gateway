/**
 * 钉钉消息中心扩展视图与设置收口模块。
 * 收口所有扩展能力到统一导航体系：
 * - 概览（含异常提醒与高频会话一键跳转回现场）
 * - 助理质量子页（风格与话术 / 知识库 / 人工修改记录一键跳转）
 * - 规则与安全子页（安全边界 / 历史离线回放 / 规则就地回滚）
 * - 设置抽屉内收口存储、文件中心、配置备份导入导出与一键脱敏诊断
 */

/** 扩展视图与克制化交互样式。 */
export const consoleViewsCss = `
  .ext-view { display: none; flex: 1; min-height: 0; overflow-y: auto; padding: 20px 24px; background: var(--bg); }
  .ext-view.open { display: block; }
  .ext-inner { max-width: 1080px; margin: 0 auto; display: flex; flex-direction: column; gap: 16px; }
  .ext-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
  .ext-head h2 { margin: 0; font-size: var(--fs-lg); font-weight: 650; }
  .kpi-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(160px, 1fr)); gap: 12px; }
  .kpi-card { background: var(--bg-elev); border: 1px solid var(--border); border-radius: var(--radius); padding: 14px 16px; }
  .kpi-label { font-size: var(--fs-sm); color: var(--muted); }
  .kpi-value { font-size: clamp(20px, 1.5vw + 12px, 26px); font-weight: 700; margin-top: 4px; line-height: 1.2; }
  .kpi-sub { font-size: var(--fs-xs); color: var(--muted); margin-top: 4px; }
  .ext-card { background: var(--bg-elev); border: 1px solid var(--border); border-radius: 12px; padding: 16px 18px; display: flex; flex-direction: column; gap: 12px; }
  .ext-card h3 { margin: 0; font-size: var(--fs-md); font-weight: 650; }
  .ext-grid-2 { display: grid; grid-template-columns: repeat(auto-fit, minmax(300px, 1fr)); gap: 14px; }
  .trend-bars { display: grid; grid-template-columns: repeat(7, 1fr); gap: 8px; align-items: end; min-height: 108px; padding-top: 8px; }
  .trend-col { display: flex; flex-direction: column; align-items: center; gap: 4px; }
  .trend-stack { width: 100%; max-width: 34px; display: flex; flex-direction: column-reverse; border-radius: 5px; overflow: hidden; background: var(--bg-panel); min-height: 6px; }
  .trend-auto { background: var(--accent); }
  .trend-manual { background: var(--success); }
  .trend-other { background: var(--warning); }
  .ext-table { width: 100%; border-collapse: collapse; font-size: var(--fs-sm); }
  .ext-table th, .ext-table td { text-align: left; padding: 7px 8px; border-bottom: 1px solid var(--border); vertical-align: top; }
  .ext-table th { color: var(--muted); font-weight: 600; }
  .ext-alert { padding: 10px 12px; border-radius: 8px; border: 1px solid var(--border); font-size: var(--fs-sm); display: flex; justify-content: space-between; gap: 10px; align-items: center; }
  .ext-alert.error { background: var(--danger-soft); border-color: var(--danger); color: var(--danger); }
  .ext-alert.warn { background: var(--warning-soft); border-color: var(--warning); color: var(--warning); }
  .ext-alert.info { background: var(--accent-soft); border-color: var(--accent); color: var(--accent-ink); }
  .ext-tabs { display: flex; gap: 6px; flex-wrap: wrap; border-bottom: 1px solid var(--border); padding-bottom: 8px; }
  .ext-tab { padding: 5px 12px; border-radius: 7px; border: 1px solid transparent; background: transparent; color: var(--muted); font-size: 12px; }
  .ext-tab.active { background: var(--accent-soft); color: var(--accent-ink); border-color: var(--accent); font-weight: 600; }
  .ext-form-row { display: grid; grid-template-columns: repeat(auto-fit, minmax(170px, 1fr)); gap: 10px; }
  .ext-pre { margin: 0; padding: 10px 12px; border-radius: 8px; background: var(--bg-panel); font-family: var(--mono); font-size: 11px; white-space: pre-wrap; word-break: break-all; max-height: 240px; overflow-y: auto; }
  .countdown-bar { display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 8px 18px; background: var(--warning-soft); border-bottom: 1px solid var(--warning); color: var(--warning); font-size: 12px; flex-wrap: wrap; }
  .countdown-bar.danger { background: var(--danger-soft); border-color: var(--danger); color: var(--danger); }
  .jump-link { background: none; border: 0; padding: 0; color: var(--accent-ink); text-align: left; font-weight: 500; cursor: pointer; text-decoration: underline; text-underline-offset: 2px; }
  .jump-link:hover { color: var(--accent); }
  /* 克制的消息反馈栏：默认低存在感，悬停消息卡片或已标记时清晰显示。 */
  .msg-actions { display: inline-flex; gap: 8px; align-self: flex-start; flex-wrap: wrap; }
  .msg-actions.reply-feedback { align-self: flex-end; margin-right: 46px; }
  .msg-actions button { padding: 2px 4px; color: var(--muted); font-size: 12px; border: 0; background: transparent; }
  .msg-actions button:hover, .msg-actions button:focus-visible { color: var(--accent-ink); background: var(--accent-soft); }
  .msg-actions button.on { background: var(--accent-soft); border-color: var(--accent); color: var(--accent-ink); opacity: 1; }
  .canned-picker { width: auto; max-width: 180px; font-size: 12px; padding: 4px 8px; }
  .review-filter-bar { display: flex; gap: 6px; padding: 0 12px 8px; flex-wrap: wrap; }
  .review-filter-bar button { font-size: 11px; padding: 3px 8px; }
  .review-filter-bar button.active { background: var(--accent-soft); color: var(--accent-ink); border-color: var(--accent); font-weight: 600; }
  .ext-guide { padding: 12px 14px; border-radius: 10px; background: var(--bg-panel); border: 1px solid var(--border); font-size: var(--fs-sm); color: var(--muted); display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
  .ext-guide strong { color: var(--text); }
  .kb-preview-hit { display: inline-flex; align-items: center; gap: 6px; padding: 4px 10px; border-radius: 999px; background: var(--accent-soft); color: var(--accent-ink); font-size: 12px; font-weight: 500; }
  .audit-filter-bar { display: flex; gap: 6px; flex-wrap: wrap; }
  .audit-filter-bar button.active { background: var(--accent-soft); color: var(--accent-ink); border-color: var(--accent); font-weight: 600; }
`

/** 顶栏警示/倒计时条与扩展主工作台骨架。 */
export const consoleViewsHtml = `
  <div id="countdownBanner" class="countdown-bar" style="display:none;"></div>
  <section id="extView" class="ext-view" aria-label="扩展工作台"></section>
`

/** 收口在「设置」分类面板中的存储、备份与高级诊断区块 HTML。 */
export const settingsOpsHtml = `
  <section class="settings-section" data-settings-cat="storage" data-search="存储 备份 迁移 导出 导入 恢复 聊天记录 历史 保留天数 文件 附件 缓存 清理">
    <h3 class="settings-cat-title">存储与备份</h3>
    <div class="adv-card" id="opsSettingsCard" data-search-item="聊天记录 保留天数 来源数 消息上限 清理媒体缓存 图片 附件">
      <h4>聊天记录与缓存</h4>
      <div class="ext-form-row">
        <div class="field"><label for="stMaxSrc">最大来源数（50–500）</label><input id="stMaxSrc" type="number" min="50" max="500" value="200" /></div>
        <div class="field"><label for="stMaxMsg">单会话消息上限（20–200）</label><input id="stMaxMsg" type="number" min="20" max="200" value="50" /></div>
        <div class="field"><label for="stDays">历史保留天数（0=不限）</label><input id="stDays" type="number" min="0" max="365" value="0" /></div>
      </div>
      <div class="btn-group">
        <button type="button" class="primary" data-ext-op="save-storage">保存存储策略</button>
        <button type="button" class="danger" data-ext-op="clear-media">清理媒体缓存</button>
      </div>
      <details>
        <summary style="cursor:pointer;font-size:12px;color:var(--muted);">查看已下载图片与附件汇总</summary>
        <div id="opsFilesList" style="margin-top:8px;max-height:180px;overflow-y:auto;"></div>
      </details>
    </div>
    <div class="adv-card" data-search-item="备份 迁移 导出 脱敏配置 导入 恢复 回滚">
      <h4>备份与迁移</h4>
      <div style="font-size:12px;color:var(--muted);">导出与备份均不含明文密钥或访问令牌。</div>
      <div class="btn-group">
        <button type="button" data-ext-op="export-cfg">导出脱敏配置</button>
        <button type="button" data-ext-op="create-backup">立即创建备份</button>
        <button type="button" class="primary" data-ext-op="import-cfg">应用下方 JSON 导入</button>
      </div>
      <textarea id="cfgJsonBox" rows="4" placeholder="点击「导出脱敏配置」查看，或粘贴导出的 JSON 后导入…"></textarea>
      <div id="opsBackupList" style="max-height:180px;overflow-y:auto;"></div>
    </div>
  </section>
  <section class="settings-section" data-settings-cat="advanced" data-search="高级 诊断 报告 脱敏 排查 模拟消息 演练 审计 日志">
    <h3 class="settings-cat-title">高级与诊断</h3>
    <div class="adv-card" data-search-item="诊断报告 脱敏 排查 导出日志">
      <h4>脱敏诊断报告</h4>
      <div style="font-size:12px;color:var(--muted);">生成可分享的脱敏运行状态报告，不含密钥与个人路径。</div>
      <div class="btn-group">
        <button type="button" class="primary" data-ext-op="run-diag">生成脱敏诊断报告</button>
        <button type="button" data-ext-op="jump-audit">查看完整操作记录</button>
      </div>
      <div id="opsDiagBox"></div>
    </div>
  </section>
`

/** 扩展视图与闭环交互脚本（运行在主控制台 IIFE 中）。 */
export const consoleViewsScript = String.raw`
  const extState = {
    page: '',
    overviewDays: 1,
    overviewData: null,
    qualityTab: 'style',
    safetyTab: 'policy',
    auditFilter: 'all',
    showKbForm: false,
    showCannedForm: false,
    kbTestQuery: '',
    replayResults: [],
    diagnosticReport: null,
    exportText: ''
  };

  /** 将底层错误或拦截原因转为通俗中文标签，原始详情保留在技术提示中。 */
  function friendlyReasonLabel(raw) {
    const text = String(raw || '').trim();
    const lower = text.toLowerCase();
    if (lower.includes('no_active_sender_termin')) return '助理投递通道未就绪';
    if (lower.includes('timeout') || lower.includes('超时')) return '助理响应超时';
    if (lower.includes('mcp')) return '助理回复工具未就绪';
    if (lower.includes('投递给 bot') || lower.includes('投递失败')) return '消息投递给助理失败';
    if (lower.includes('发送失败') || lower.includes('dws')) return '钉钉发送通道异常';
    return text.length > 42 ? text.slice(0, 42) + '…' : text;
  }

  /** 将安全回放动作码转为可读中文状态。 */
  function friendlySafetyAction(action) {
    const map = { allow: '允许自动发送', draft_only: '转人工审核', notify_only: '仅提醒不回复', blocked: '已拦截' };
    return map[action] || String(action || '未知');
  }

  /** 将审计日志动作码转为可读中文标签与色调。 */
  function friendlyAuditAction(action) {
    const map = {
      outbound_sent: ['发送成功', 'success'],
      auto_sent: ['自动回复', 'success'],
      reply_skipped: ['选择不回复', ''],
      delivery_failed: ['投递失败', 'danger'],
      outbound_failed: ['发送失败', 'danger'],
      system_error: ['系统异常', 'danger'],
      guardrail_blocked: ['安全拦截', 'warning'],
      safety_blocked: ['策略拦截', 'warning'],
      draft_created: ['转待审核', 'warning'],
      draft_discarded: ['已忽略草稿', ''],
      takeover: ['人工接管', 'accent'],
      config_updated: ['配置变更', 'accent']
    };
    return map[action] || [String(action || '系统事件'), String(action || '').includes('fail') || String(action || '').includes('error') ? 'danger' : ''];
  }

  /** 统一切换主工作台视图：空字符串代表回到会话主栏。 */
  function openExtView(page) {
    extState.page = page || '';
    const isExt = Boolean(extState.page);
    if (isExt) {
      if ($('management')) $('management').hidden = true;
      if ($('settingsView')) $('settingsView').classList.remove('open');
    }
    const mainEl = document.querySelector('.main');
    if (mainEl) {
      mainEl.hidden = isExt;
      mainEl.style.display = isExt ? 'none' : '';
    }
    const viewEl = $('extView');
    if (viewEl) viewEl.classList.toggle('open', isExt);
    if (extState.page === 'overview') syncNavActive('overviewNav', 'overview:stats');
    else if (extState.page === 'audit') syncNavActive('overviewNav', 'overview:audit');
    else if (extState.page === 'safety') syncNavActive('botsNav', 'rules:' + (extState.safetyTab || 'policy'));
    else if (!isExt && $('management')?.hidden !== false && !$('settingsView')?.classList.contains('open')) syncNavActive('inboxNav');
    if (extState.page === 'overview') void loadOverviewRange(extState.overviewDays);
    renderExtView();
  }

  function closeExtView() {
    if (!extState.page) return;
    openExtView('');
  }

  /** 从任意分析/记录视图一键跳转回对应会话现场。 */
  function jumpToSource(sourceKey) {
    if (!sourceKey) return;
    closeExtView();
    if ($('management')) $('management').hidden = true;
    if ($('settingsView')) $('settingsView').classList.remove('open');
    state.selectedSourceKey = sourceKey;
    state.review = false;
    syncNavActive('inboxNav');
    if ($('reviewList')) $('reviewList').hidden = true;
    if ($('inboxList')) $('inboxList').hidden = false;
    renderAll();
  }

  /** 一键跳转到「会话 → 待审」筛选，直接定位待审会话。 */
  function jumpToReview() {
    closeExtView();
    if ($('management')) $('management').hidden = true;
    if ($('settingsView')) $('settingsView').classList.remove('open');
    const mainEl = document.querySelector('.main');
    if (mainEl) {
      mainEl.hidden = false;
      mainEl.style.display = '';
    }
    state.review = false;
    state.filter = 'pending';
    if ($('reviewList')) $('reviewList').hidden = true;
    if ($('inboxList')) $('inboxList').hidden = false;
    syncNavActive('inboxNav');
    renderAll();
  }

  async function loadOverviewRange(days) {
    extState.overviewDays = days;
    try {
      const res = await apiGet('/api/overview?days=' + encodeURIComponent(String(days)));
      if (res && res.overview) {
        extState.overviewData = res.overview;
        renderExtView();
      }
    } catch (err) {
      showToast('加载概览失败：' + err.message, 'danger');
    }
  }

  async function loadDiagnostics() {
    try {
      const res = await apiGet('/api/diagnostics');
      if (res && res.report) {
        extState.diagnosticReport = res.report;
        renderOpsSettings();
      }
    } catch (err) {
      showToast('诊断检查失败：' + err.message, 'danger');
    }
  }

  /** 顶栏警示条：仅在紧急停止、异常降级或倒计时队列非空时展示，平时零占用。 */
  function renderCountdownBanner() {
    const bar = $('countdownBanner');
    if (!bar || !state.snapshot) return;
    const snap = state.snapshot;
    const sp = snap.safetyPolicy || {};
    const sr = snap.safetyRuntime || { degraded: false, scheduledSends: [] };
    const parts = [];
    let isDanger = false;
    if (sp.emergencyStop) {
      isDanger = true;
      parts.push('<span><strong>紧急停止生效中</strong>：所有自动外发已暂停，仅保留监听与草稿</span><button type="button" class="danger" data-ext-op="emergency-off">解除紧急停止</button>');
    } else if (sr.degraded) {
      isDanger = true;
      parts.push('<span><strong>安全中心已自动降级</strong>：' + escapeHtml(sr.degradedReason || '连续异常') + '</span><button type="button" class="primary" data-ext-op="clear-degraded">解除降级</button>');
    }
    const sched = Array.isArray(sr.scheduledSends) ? sr.scheduledSends : [];
    for (const item of sched) {
      const left = Math.max(0, Math.ceil((item.fireAt - Date.now()) / 1000));
      parts.push('<span>即将自动回复 <strong>' + escapeHtml(item.chatName) + '</strong>（约 ' + left + 's）：' + escapeHtml(item.replyText.slice(0, 42)) + '</span><button type="button" class="danger" data-ext-op="cancel-sched" data-id="' + escapeHtml(item.id) + '">撤销并转待审</button>');
    }
    if (!parts.length) {
      bar.style.display = 'none';
      bar.innerHTML = '';
    } else {
      bar.style.display = 'flex';
      bar.classList.toggle('danger', isDanger);
      bar.innerHTML = parts.join('');
    }
  }

  /** 渲染「数据概览」页（所有高频来源与异常提醒均可点击直达现场）。 */
  function renderOverviewHtml(ov) {
    const e = escapeHtml;
    const pct = (v) => Math.round((Number(v) || 0) * 1000) / 10 + '%';
    const sec = (ms) => ms > 0 ? (ms / 1000).toFixed(1) + 's' : '0s';
    const maxDay = Math.max(1, ...(ov.dailyTrend || []).map((d) => d.total));
    const bars = (ov.dailyTrend || []).map((d) => {
      const h = (n) => Math.round((n / maxDay) * 82);
      return '<div class="trend-col">' +
        '<div style="font-size:11px;color:var(--muted);">' + d.total + '</div>' +
        '<div class="trend-stack">' +
          '<div class="trend-auto" style="height:' + h(d.autoSent) + 'px" title="自动:' + d.autoSent + '"></div>' +
          '<div class="trend-manual" style="height:' + h(d.manualSent) + 'px" title="人工:' + d.manualSent + '"></div>' +
          '<div class="trend-other" style="height:' + h(d.pendingOrOther) + 'px" title="待审/其他:' + d.pendingOrOther + '"></div>' +
        '</div>' +
        '<div style="font-size:10px;color:var(--muted);">' + e(d.date.slice(5)) + '</div>' +
      '</div>';
    }).join('');
    const alertOpMap = {
      audit: 'jump-audit',
      review: 'jump-review',
      bots: 'open-bots-mgmt',
      rules: 'jump-safety',
      settings: 'open-settings'
    };
    const alertsHtml = (ov.alerts || []).length
      ? ov.alerts.map((a) => {
          const op = alertOpMap[a.actionTarget] || 'jump-review';
          const btnText = a.actionLabel || '前往待审核';
          return '<div class="ext-alert ' + e(a.level) + '"><div><strong>' + e(a.title) + '</strong> · ' + e(a.detail) + '</div><button type="button" data-ext-op="' + op + '">' + e(btnText) + '</button></div>';
        }).join('')
      : '<div style="font-size:12px;color:var(--muted);">当前运行平稳，无异常提醒。</div>';
    const botRows = (ov.assistants || []).length
      ? ov.assistants.map((a) => '<tr><td><strong>' + e(a.botName) + '</strong></td><td>' + a.totalHandled + '</td><td>' + a.autoSent + '</td><td>' + a.manualSent + '</td><td>' + sec(a.avgTotalMs) + '</td><td>👍 ' + a.thumbsUp + ' / 👎 ' + a.thumbsDown + '</td></tr>').join('')
      : '<tr><td colspan="6" style="color:var(--muted);">暂无助理处理记录</td></tr>';
    const topSrcRows = (ov.topSources || []).map((s) =>
      '<div style="display:flex;justify-content:space-between;font-size:12px;padding:4px 0;"><button type="button" class="jump-link" data-ext-op="jump-source" data-sk="' + e(s.sourceKey) + '">' + e(s.chatName) + '</button><strong>' + s.count + ' 条</strong></div>'
    ).join('') || '<div style="font-size:12px;color:var(--muted);">暂无数据</div>';
    const reasonRows = (ov.failureReasons || []).map((r) =>
      '<div style="display:flex;justify-content:space-between;gap:8px;font-size:12px;padding:4px 0;" title="' + e(r.reason) + '"><span>' + e(friendlyReasonLabel(r.reason)) + '</span><strong style="white-space:nowrap;">' + r.count + ' 次</strong></div>'
    ).join('') || '<div style="font-size:12px;color:var(--muted);">无失败或拦截记录</div>';
    const ruleHitRows = (ov.ruleHits || []).map((r) =>
      '<div style="display:flex;justify-content:space-between;font-size:12px;padding:4px 0;"><span>' + e(r.ruleName) + '</span><strong>' + r.count + ' 次</strong></div>'
    ).join('') || '<div style="font-size:12px;color:var(--muted);">暂无规则命中记录</div>';
    const usage = ov.usageStats || { estimatedInputTokens: 0, estimatedOutputTokens: 0, estimatedTotalTokens: 0, byBot: [], note: '' };
    const fmtTok = (n) => n >= 1000 ? (n / 1000).toFixed(1) + 'k' : String(n || 0);
    const sugHtml = (ov.qualitySuggestions || []).length
      ? ov.qualitySuggestions.map((s) => {
          const actionBtn = s.sourceKey
            ? '<button type="button" data-ext-op="jump-source" data-sk="' + e(s.sourceKey) + '">查看会话</button>'
            : s.actionTarget
              ? '<button type="button" data-ext-op="' + (alertOpMap[s.actionTarget] || 'jump-audit') + '">' + e(s.actionLabel || '前往查看') + '</button>'
              : '';
          return '<div class="ext-alert ' + e(s.level) + '"><div><strong>' + e(s.title) + '</strong> · ' + e(s.detail) + '</div>' + actionBtn + '</div>';
        }).join('')
      : '<div style="font-size:12px;color:var(--muted);">暂无优化建议</div>';
    const timeline = (state.snapshot?.transportTimeline || []).slice(0, 12);
    const timelineHtml = timeline.length
      ? timeline.map((ev) => {
          const cls = ev.state === 'connected' ? 'success' : (ev.state === 'error' ? 'danger' : 'warning');
          return '<div style="display:flex;justify-content:space-between;gap:8px;font-size:12px;padding:4px 0;border-bottom:1px solid var(--border);">' +
            '<span><span class="badge ' + cls + '">' + e(ev.channel) + '</span> ' + e(ev.message) + '</span>' +
            '<span style="color:var(--muted);white-space:nowrap;">' + new Date(ev.at).toLocaleString() + '</span>' +
          '</div>';
        }).join('')
      : '<div style="font-size:12px;color:var(--muted);">暂无连接波动记录</div>';
    const botTokRows = (usage.byBot || []).map((b) =>
      '<div style="display:flex;justify-content:space-between;font-size:12px;padding:4px 0;"><span>' + e(b.botName) + '（' + b.calls + ' 次）</span><strong>~' + fmtTok(b.estimatedTokens) + ' tok</strong></div>'
    ).join('') || '<div style="font-size:12px;color:var(--muted);">暂无估算用量</div>';
    return '<div class="ext-inner">' +
      '<div class="ext-tabs">' +
        '<button type="button" class="ext-tab active" data-ext-op="go-overview">数据概览</button>' +
        '<button type="button" class="ext-tab" data-ext-op="jump-audit">操作记录</button>' +
      '</div>' +
      '<div class="ext-head"><h2>数据概览</h2><div class="btn-group">' +
        '<button type="button" class="' + (extState.overviewDays === 1 ? 'primary' : '') + '" data-ext-op="ov-range" data-days="1">今天</button>' +
        '<button type="button" class="' + (extState.overviewDays === 7 ? 'primary' : '') + '" data-ext-op="ov-range" data-days="7">近 7 天</button>' +
        '<button type="button" class="' + (extState.overviewDays === 30 ? 'primary' : '') + '" data-ext-op="ov-range" data-days="30">近 30 天</button>' +
      '</div></div>' +
      '<div class="kpi-grid">' +
        '<div class="kpi-card"><div class="kpi-label">收到消息</div><div class="kpi-value">' + ov.receivedCount + '</div><div class="kpi-sub">风险拦截 ' + ov.riskBlockedCount + '</div></div>' +
        '<div class="kpi-card"><div class="kpi-label">自动回复</div><div class="kpi-value">' + ov.autoRepliedCount + '</div><div class="kpi-sub">自动处理率 ' + pct(ov.autoHandleRate) + '</div></div>' +
        '<div class="kpi-card"><div class="kpi-label">人工处理</div><div class="kpi-value">' + ov.manualHandledCount + '</div><div class="kpi-sub"><button type="button" class="jump-link" data-ext-op="jump-review">待审核 ' + ov.pendingDraftCount + '</button></div></div>' +
        '<div class="kpi-card"><div class="kpi-label">平均响应</div><div class="kpi-value">' + sec(ov.avgResponseMs) + '</div><div class="kpi-sub">发送成功率 ' + pct(ov.sendSuccessRate) + '</div></div>' +
        '<div class="kpi-card"><div class="kpi-label">原稿采纳率</div><div class="kpi-value">' + pct(ov.adoptionRate) + '</div><div class="kpi-sub">人工修改率 ' + pct(ov.editRate) + '</div></div>' +
        '<div class="kpi-card"><div class="kpi-label">估算 Token</div><div class="kpi-value">~' + fmtTok(usage.estimatedTotalTokens) + '</div><div class="kpi-sub">入 ' + fmtTok(usage.estimatedInputTokens) + ' / 出 ' + fmtTok(usage.estimatedOutputTokens) + '</div></div>' +
      '</div>' +
      '<div class="ext-card"><h3>需要关注</h3>' + alertsHtml + '</div>' +
      '<div class="ext-card"><h3>回复质量优化建议（自动归因）</h3>' + sugHtml + '</div>' +
      '<div class="ext-grid-2">' +
        '<div class="ext-card"><h3>近 7 天趋势（蓝=自动 · 绿=人工 · 黄=待审）</h3><div class="trend-bars">' + bars + '</div></div>' +
        '<div class="ext-card"><h3>高频会话、规则命中与拦截分布</h3><div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:12px;"><div><strong style="font-size:12px;">高频会话（点击直达）</strong>' + topSrcRows + '</div><div><strong style="font-size:12px;">规则命中排行</strong>' + ruleHitRows + '</div><div><strong style="font-size:12px;">失败与拦截原因</strong>' + reasonRows + '</div></div></div>' +
      '</div>' +
      '<div class="ext-card"><h3>助理表现</h3><table class="ext-table"><thead><tr><th>助理</th><th>总处理</th><th>自动回复</th><th>人工放行</th><th>平均耗时</th><th>评价</th></tr></thead><tbody>' + botRows + '</tbody></table></div>' +
      '<div class="ext-grid-2">' +
        '<div class="ext-card"><h3>估算 Token 分布</h3><div style="font-size:11px;color:var(--muted);">' + e(usage.note) + '</div>' + botTokRows + '</div>' +
        '<div class="ext-card"><h3>监听连接与恢复时间线</h3>' + timelineHtml + '</div>' +
      '</div>' +
    '</div>';
  }

  /** 渲染「规则与安全」的安全策略与历史回放子页（就地附带规则回滚）。 */
  function renderSafetyHtml(snap) {
    const e = escapeHtml;
    const sp = snap.safetyPolicy || {};
    const sr = snap.safetyRuntime || { degraded: false, consecutiveErrors: 0, scheduledSends: [] };
    const tab = extState.safetyTab;
    const backups = (snap.configBackups || []).slice(0, 6);
    const dayNames = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
    const dayChecks = dayNames.map((name, idx) =>
      '<label style="display:inline-flex;align-items:center;gap:4px;font-size:12px;"><input type="checkbox" name="sfWorkDay" value="' + idx + '"' + ((sp.workDays || [1,2,3,4,5]).includes(idx) ? ' checked' : '') + ' />' + name + '</label>'
    ).join(' ');

    let body = '';
    if (tab === 'replay') {
      const rows = (extState.replayResults || []).map((r) =>
        '<tr><td><button type="button" class="jump-link" data-ext-op="jump-source" data-sk="' + e(r.sourceKey) + '">' + e(r.chatName) + '</button><div style="font-size:11px;color:var(--muted);">' + e(r.textPreview) + '</div></td><td>' + e(r.matchedBot) + ' / ' + e(r.matchedRule) + '</td><td><span class="badge ' + (r.safetyAction === 'allow' ? 'success' : 'warning') + '">' + e(friendlySafetyAction(r.safetyAction)) + '</span> ' + e(r.safetyReason) + '</td><td>' + e((r.knowledgeRefs || []).join('、') || '无') + '</td></tr>'
      ).join('') || '<tr><td colspan="4" style="color:var(--muted);">点击上方「测试最近 15 条消息」按钮，离线试算当前回复规则、安全策略与知识库命中结果（绝不触发真实外发）。</td></tr>';
      body = '<div class="ext-card"><h3>用历史消息测试回复规则</h3><div class="btn-group"><button type="button" class="primary" data-ext-op="run-replay">测试最近 15 条消息</button></div><table class="ext-table"><thead><tr><th>历史消息</th><th>匹配助理与规则</th><th>安全评估</th><th>知识库依据</th></tr></thead><tbody>' + rows + '</tbody></table></div>';
    } else if (tab === 'rollback') {
      const bRows = backups.map((b) =>
        '<tr><td>' + new Date(b.createdAt).toLocaleString() + '</td><td>' + e(b.reason) + '</td><td>' + b.bindingsCount + ' 条规则</td><td><button type="button" data-ext-op="restore-rules" data-id="' + e(b.id) + '">恢复此版本</button></td></tr>'
      ).join('') || '<tr><td colspan="4" style="color:var(--muted);">暂无规则变更历史（保存或删除回复规则时自动留存）。</td></tr>';
      body = '<div class="ext-card"><h3>回复规则历史版本</h3><table class="ext-table"><thead><tr><th>时间</th><th>变更说明</th><th>规则数</th><th>操作</th></tr></thead><tbody>' + bRows + '</tbody></table></div>';
    } else {
      body =
        (sp.emergencyStop ? '<div class="ext-alert error"><strong>紧急停止生效中</strong>：所有自动外发已暂停，仅保留监听与草稿生成。</div>' : '') +
        (sr.degraded ? '<div class="ext-alert error"><strong>异常自动降级生效中</strong>：' + e(sr.degradedReason || '连续异常') + '</div>' : '') +
        '<div class="ext-grid-2">' +
          '<div class="ext-card"><h3>黑白名单边界</h3>' +
            '<label class="toggle-pill" style="width:fit-content;"><input id="sfWhitelistMode" type="checkbox"' + (sp.whitelistMode ? ' checked' : '') + ' /><span>仅白名单允许自动发送</span></label>' +
            '<div class="field"><label for="sfWhitelist">白名单（每行一个：昵称 / 群名 / 会话ID）</label><textarea id="sfWhitelist" rows="3">' + e((sp.whitelist || []).join('\n')) + '</textarea></div>' +
            '<div class="field"><label for="sfBlacklist">黑名单（命中永远转待审）</label><textarea id="sfBlacklist" rows="3">' + e((sp.blacklist || []).join('\n')) + '</textarea></div>' +
          '</div>' +
          '<div class="ext-card"><h3>工作时间与节假日</h3>' +
            '<label class="toggle-pill" style="width:fit-content;"><input id="sfWorkHours" type="checkbox"' + (sp.workHoursEnabled ? ' checked' : '') + ' /><span>仅工作时间内自动回复</span></label>' +
            '<div style="display:flex;gap:8px;flex-wrap:wrap;">' + dayChecks + '</div>' +
            '<div class="ext-form-row">' +
              '<div class="field"><label for="sfWorkStart">开始 (HH:mm)</label><input id="sfWorkStart" type="text" value="' + e(sp.workStart || '09:00') + '" /></div>' +
              '<div class="field"><label for="sfWorkEnd">结束 (HH:mm)</label><input id="sfWorkEnd" type="text" value="' + e(sp.workEnd || '18:00') + '" /></div>' +
              '<div class="field"><label for="sfOffAction">非工作时间</label><select id="sfOffAction"><option value="draft_only"' + (sp.offHoursAction !== 'notify_only' ? ' selected' : '') + '>转为待审</option><option value="notify_only"' + (sp.offHoursAction === 'notify_only' ? ' selected' : '') + '>仅提醒</option></select></div>' +
            '</div>' +
            '<div class="field"><label for="sfHolidays">节假日（每行 YYYY-MM-DD）</label><textarea id="sfHolidays" rows="2">' + e((sp.holidays || []).join('\n')) + '</textarea></div>' +
          '</div>' +
        '</div>' +
        '<div class="ext-grid-2">' +
          '<div class="ext-card"><h3>敏感内容保护</h3>' +
            '<label class="toggle-pill" style="width:fit-content;"><input id="sfSensitiveOn" type="checkbox"' + (sp.sensitiveCheckEnabled ? ' checked' : '') + ' /><span>命中金额/承诺/账号/隐私时强制审核</span></label>' +
            '<div class="field"><label for="sfSensitiveWords">敏感关键词（逗号或换行分隔）</label><textarea id="sfSensitiveWords" rows="4">' + e((sp.sensitiveKeywords || []).join('，')) + '</textarea></div>' +
          '</div>' +
          '<div class="ext-card"><h3>频控、防互聊、倒计时与降级</h3>' +
            '<div class="ext-form-row">' +
              '<div class="field"><label for="sfMaxHour">单联系人每小时上限（0=不限）</label><input id="sfMaxHour" type="number" min="0" max="200" value="' + Number(sp.maxRepliesPerContactPerHour || 0) + '" /></div>' +
              '<div class="field"><label for="sfConsecutive">连续自动回复保护（0=关）</label><input id="sfConsecutive" type="number" min="0" max="50" value="' + Number(sp.consecutiveAutoReplyLimit || 0) + '" /></div>' +
              '<div class="field"><label for="sfCountdown">发送前倒计时秒数（0=立即发）</label><input id="sfCountdown" type="number" min="0" max="60" value="' + Number(sp.sendCountdownSeconds || 0) + '" /></div>' +
              '<div class="field"><label for="sfDegradeErr">连续异常自动降级（0=关）</label><input id="sfDegradeErr" type="number" min="0" max="50" value="' + Number(sp.autoDegradeOnErrors || 0) + '" /></div>' +
            '</div>' +
          '</div>' +
        '</div>';
    }

    const safetyTitle = tab === 'replay' ? '测试回复规则' : (tab === 'rollback' ? '历史版本' : '安全策略');
    return '<div class="ext-inner">' +
      '<div class="ext-tabs">' +
        '<button type="button" class="ext-tab" data-ext-op="open-bots-mgmt">回复助理</button>' +
        '<button type="button" class="ext-tab ' + (tab === 'replay' || tab === 'rollback' ? 'active' : '') + '" data-ext-op="open-rules-mgmt">回复规则</button>' +
        '<button type="button" class="ext-tab ' + (tab === 'policy' ? 'active' : '') + '" data-ext-op="jump-safety">安全策略</button>' +
      '</div>' +
      '<div class="ext-head"><h2>' + safetyTitle + '</h2><div class="btn-group">' +
        (tab === 'replay' || tab === 'rollback'
          ? '<button type="button" data-ext-op="open-rules-mgmt">‹ 返回规则列表</button>'
          : '') +
        (tab === 'policy'
          ? '<button type="button" class="primary" data-ext-op="save-safety">保存安全策略</button>' +
            '<button type="button" class="' + (sp.emergencyStop ? 'primary' : 'danger') + '" data-ext-op="toggle-emergency">' + (sp.emergencyStop ? '解除紧急停止' : '紧急停止自动外发') + '</button>'
          : '') +
        (sr.degraded ? '<button type="button" class="primary" data-ext-op="clear-degraded">解除降级</button>' : '') +
      '</div></div>' +
      body + '</div>';
  }

  /** 渲染「AI 回复风格」「快捷回复」「知识库」「修改对比」页面。 */
  function renderQualityHtml(snap) {
    const e = escapeHtml;
    const qc = snap.qualityConfig || { replyStyle: 'natural', customStylePrompt: '', cannedReplies: [], knowledgeBase: [], editHistory: [] };
    const tab = extState.qualityTab;
    let body = '';
    let headAction = '';
    if (tab === 'style') {
      body =
        '<div class="ext-guide"><div><strong>AI 回复风格</strong>：统一控制所有助理在生成钉钉回复时的语气与长度，不影响你手动发送的内容。</div></div>' +
        '<div class="ext-card"><h3>全局 AI 回复风格</h3>' +
          '<div class="field"><label for="qStyle">回复风格</label><select id="qStyle">' +
            '<option value="natural"' + (qc.replyStyle === 'natural' ? ' selected' : '') + '>自然礼貌（默认）</option>' +
            '<option value="concise"' + (qc.replyStyle === 'concise' ? ' selected' : '') + '>简洁精炼（1–3 句直奔结论）</option>' +
            '<option value="formal"' + (qc.replyStyle === 'formal' ? ' selected' : '') + '>正式商务（严谨书面语）</option>' +
            '<option value="custom"' + (qc.replyStyle === 'custom' ? ' selected' : '') + '>自定义风格</option>' +
          '</select></div>' +
          '<div class="field"><label for="qCustomStyle">自定义风格说明</label><textarea id="qCustomStyle" rows="3" placeholder="选择「自定义风格」时生效，例如：先给结论，再用要点说明，控制在 120 字内…">' + e(qc.customStylePrompt || '') + '</textarea></div>' +
          '<div class="btn-group"><button type="button" class="primary" data-ext-op="save-style">保存回复风格</button></div>' +
        '</div>';
    } else if (tab === 'canned') {
      const cannedList = qc.cannedReplies || [];
      headAction = '<button type="button" class="primary" data-ext-op="toggle-canned-form">' + (extState.showCannedForm ? '收起表单' : '+ 新增快捷回复') + '</button>';
      const cannedRows = cannedList.map((c) =>
        '<tr><td><strong>' + e(c.title) + '</strong><div style="color:var(--muted);font-size:11px;">' + e((c.tags || []).join(' · ')) + '</div></td><td>' + e(c.content) + '</td><td><button type="button" class="danger" data-ext-op="del-canned" data-id="' + e(c.id) + '">删除</button></td></tr>'
      ).join('') || '<tr><td colspan="3" style="color:var(--muted);">暂无快捷回复。点击右上角「+ 新增快捷回复」，保存后即可在聊天与待审核输入框一键插入。</td></tr>';
      body =
        '<div class="ext-guide"><div><strong>快捷回复</strong>：专供你人工回复或修改待审草稿时一键插入的常用话术，不会自动触发 AI 发送。</div></div>' +
        (extState.showCannedForm
          ? '<div class="ext-card"><h3>新增快捷回复</h3>' +
              '<div class="ext-form-row"><div class="field"><label for="cTitle">标题</label><input id="cTitle" type="text" placeholder="如：稍后跟进" /></div><div class="field"><label for="cTags">标签（可选）</label><input id="cTags" type="text" placeholder="客服, 通用" /></div></div>' +
              '<div class="field"><label for="cContent">正文内容</label><textarea id="cContent" rows="2" placeholder="如：收到，我确认后尽快回复你。"></textarea></div>' +
              '<div class="btn-group"><button type="button" class="primary" data-ext-op="save-canned">保存快捷回复</button><button type="button" data-ext-op="toggle-canned-form">取消</button></div>' +
            '</div>'
          : '') +
        '<div class="ext-card"><h3>已保存快捷回复（' + cannedList.length + '）</h3><table class="ext-table"><thead><tr><th>标题</th><th>正文</th><th>操作</th></tr></thead><tbody>' + cannedRows + '</tbody></table></div>';
    } else if (tab === 'kb') {
      const kbList = qc.knowledgeBase || [];
      headAction = '<div class="btn-group"><button type="button" data-ext-op="fill-kb-example">填入示例</button><button type="button" class="primary" data-ext-op="toggle-kb-form">' + (extState.showKbForm ? '收起表单' : '+ 新增知识条目') + '</button></div>';
      const query = String(extState.kbTestQuery || '').trim().toLowerCase();
      const matchedKb = query
        ? kbList.filter((k) => (k.keywords || []).some((kw) => kw && query.includes(String(kw).toLowerCase())) || String(k.title || '').toLowerCase().includes(query))
        : [];
      const previewHtml = query
        ? (matchedKb.length
            ? '<div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;"><span style="font-size:12px;color:var(--muted);">将自动注入以下知识：</span>' + matchedKb.map((k) => '<span class="kb-preview-hit">📚 ' + e(k.title) + '</span>').join('') + '</div>'
            : '<div style="font-size:12px;color:var(--muted);">未命中任何知识库条目，将由助理按常规能力回复。</div>')
        : '<div style="font-size:12px;color:var(--muted);">输入一句对方可能发送的问题，实时预览会命中哪些知识条目。</div>';
      const items = kbList.map((k) =>
        '<tr><td><strong>' + e(k.title) + '</strong><div><span class="badge">' + e(k.category) + '</span></div></td><td>' + e((k.keywords || []).join('、')) + '</td><td>' + e(k.content.slice(0, 140)) + '</td><td><button type="button" class="danger" data-ext-op="del-kb" data-id="' + e(k.id) + '">删除</button></td></tr>'
      ).join('') || '<tr><td colspan="4" style="color:var(--muted);">暂无知识库条目。点击右上角「填入示例」或「+ 新增知识条目」开始沉淀常用问答。</td></tr>';
      body =
        '<div class="ext-guide"><div><strong>什么时候会用到知识库？</strong> 收到消息时，只要包含下方任意「触发关键词」，系统就会自动把对应知识提供给 AI，并在回复详情中标明依据。</div></div>' +
        (extState.showKbForm
          ? '<div class="ext-card"><h3>新增知识库条目</h3>' +
              '<div class="ext-form-row"><div class="field"><label for="kbTitle">标题</label><input id="kbTitle" type="text" placeholder="如：发票开具规则" /></div><div class="field"><label for="kbCat">分类</label><input id="kbCat" type="text" value="常见问题" /></div><div class="field"><label for="kbKw">触发关键词（逗号分隔）</label><input id="kbKw" type="text" placeholder="发票, 开票, 税号" /></div></div>' +
              '<div class="field"><label for="kbContent">知识正文</label><textarea id="kbContent" rows="3" placeholder="填写标准答复口径或业务规则…"></textarea></div>' +
              '<div class="btn-group"><button type="button" class="primary" data-ext-op="save-kb">保存知识条目</button><button type="button" data-ext-op="toggle-kb-form">取消</button></div></div>'
          : '') +
        '<div class="ext-card"><h3>关键词匹配预览</h3>' +
          '<input id="kbTestInput" type="search" value="' + e(extState.kbTestQuery || '') + '" placeholder="试试输入一句消息，例如：请问怎么开发票？" />' +
          previewHtml +
        '</div>' +
        '<div class="ext-card"><h3>知识库列表（' + kbList.length + '）</h3><table class="ext-table"><thead><tr><th>标题/分类</th><th>触发关键词</th><th>正文摘要</th><th>操作</th></tr></thead><tbody>' + items + '</tbody></table></div>';
    } else {
      const rows = (qc.editHistory || []).map((ed) =>
        '<tr><td><button type="button" class="jump-link" data-ext-op="jump-source" data-sk="' + e(ed.sourceKey) + '">' + e(ed.chatName) + '</button><div style="font-size:11px;color:var(--muted);">' + e(ed.botName) + ' · 改动 ' + Math.round((ed.changedRatio || 0) * 100) + '%</div></td><td>' + e(ed.originalText) + '</td><td>' + e(ed.finalText) + '</td></tr>'
      ).join('') || '<tr><td colspan="3" style="color:var(--muted);">暂无人工修改对比记录（审核修改并放行草稿后自动沉淀）。</td></tr>';
      body = '<div class="ext-card"><h3>AI 原稿与人工最终发送对比（点击会话直达）</h3><table class="ext-table"><thead><tr><th>会话/助理</th><th>AI 原稿</th><th>最终发送</th></tr></thead><tbody>' + rows + '</tbody></table></div>';
    }
    const qualityTitle = tab === 'kb' ? '知识库' : (tab === 'canned' ? '快捷回复' : (tab === 'edits' ? '修改对比' : 'AI 回复风格'));
    return '<div class="ext-inner">' +
      '<div class="ext-head"><h2>' + qualityTitle + '</h2>' + headAction + '</div>' +
      body + '</div>';
  }

  /** 渲染独立「操作记录」页（系统审计、投递与发送异常明细）。 */
  function renderAuditHtml(snap) {
    const e = escapeHtml;
    const allLogs = snap.auditLogs || [];
    const filter = extState.auditFilter || 'all';
    const isErrLog = (a) => /fail|error|block/i.test(String(a.action || '')) || /失败|异常|拦截/.test(String(a.summary || ''));
    const filtered = allLogs.filter((a) => {
      if (filter === 'errors') return isErrLog(a);
      if (filter === 'auto') return a.action === 'auto_sent' || a.action === 'outbound_sent';
      return true;
    });
    const errCount = allLogs.filter(isErrLog).length;
    const rows = filtered.slice(0, 80).map((a) => {
      const [label, tone] = friendlyAuditAction(a.action);
      const latText = a.latency
        ? '总计 ' + a.latency.totalMs + 'ms（入站 ' + a.latency.gatewayInMs + 'ms · 思考 ' + a.latency.botThinkMs + 'ms · 发送 ' + a.latency.outboundSendMs + 'ms）'
        : '';
      return '<div class="audit-item">' +
        '<div class="source-row-top">' +
          '<div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;">' +
            '<span class="badge ' + tone + '">' + e(label) + '</span>' +
            '<strong>' + e(friendlyReasonLabel(a.summary)) + '</strong>' +
          '</div>' +
          '<span style="color:var(--muted);white-space:nowrap;">' + e(formatTime(a.at)) + '</span>' +
        '</div>' +
        (a.summary && a.summary !== friendlyReasonLabel(a.summary)
          ? '<details style="margin-top:4px;"><summary style="cursor:pointer;font-size:11px;color:var(--muted);">查看技术详情</summary><div class="ext-pre" style="margin-top:4px;">' + e(a.summary) + '</div></details>'
          : '') +
        '<div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;margin-top:4px;">' +
          (a.deliveredBy ? '<span class="badge success">' + e(a.deliveredBy) + '</span>' : '') +
          (latText ? '<span class="badge ' + latencyBadgeCls(a.latency.totalMs) + '">' + e(latText) + '</span>' : '') +
        '</div>' +
      '</div>';
    }).join('') || '<div style="font-size:12px;color:var(--muted);padding:12px 0;">当前筛选下暂无操作记录。</div>';
    return '<div class="ext-inner">' +
      '<div class="ext-tabs">' +
        '<button type="button" class="ext-tab" data-ext-op="go-overview">数据概览</button>' +
        '<button type="button" class="ext-tab active" data-ext-op="jump-audit">操作记录</button>' +
      '</div>' +
      '<div class="ext-head"><h2>操作记录</h2><div class="btn-group">' +
        '<button type="button" data-ext-op="open-settings-diag">生成诊断报告</button>' +
        '<button type="button" class="danger" data-ext-op="clear-audit">清空操作记录</button>' +
      '</div></div>' +
      '<div class="ext-guide"><div>记录自动回复、人工发送、策略拦截与投递异常明细。历史异常记录不会停留在「待审核」队列中。</div></div>' +
      '<div class="ext-card">' +
        '<div class="audit-filter-bar">' +
          '<button type="button" class="' + (filter === 'all' ? 'active' : '') + '" data-ext-op="audit-filter" data-filter="all">全部 (' + allLogs.length + ')</button>' +
          '<button type="button" class="' + (filter === 'errors' ? 'active' : '') + '" data-ext-op="audit-filter" data-filter="errors">异常与拦截 (' + errCount + ')</button>' +
          '<button type="button" class="' + (filter === 'auto' ? 'active' : '') + '" data-ext-op="audit-filter" data-filter="auto">发送成功</button>' +
        '</div>' +
        '<div style="display:flex;flex-direction:column;gap:8px;">' + rows + '</div>' +
      '</div>' +
    '</div>';
  }

  /** 渲染收口在「全局设置」抽屉中的存储、文件中心、配置备份与诊断模块。 */
  function renderOpsSettings() {
    const snap = state.snapshot;
    if (!snap) return;
    const e = escapeHtml;
    const sp = snap.storagePolicy || { maxSources: 200, maxMessagesPerSource: 50, retentionDays: 0 };
    if ($('stMaxSrc') && document.activeElement !== $('stMaxSrc')) $('stMaxSrc').value = String(sp.maxSources);
    if ($('stMaxMsg') && document.activeElement !== $('stMaxMsg')) $('stMaxMsg').value = String(sp.maxMessagesPerSource);
    if ($('stDays') && document.activeElement !== $('stDays')) $('stDays').value = String(sp.retentionDays);

    if ($('opsFilesList')) {
      const items = [];
      for (const s of (snap.sources || [])) {
        for (const m of (s.messages || [])) {
          for (const a of (m.media || [])) {
            items.push('<div style="display:flex;justify-content:space-between;gap:8px;padding:4px 0;border-bottom:1px solid var(--border);font-size:12px;"><span>' + e(s.chatName) + ' · ' + e(a.fileName || a.mediaId || '附件') + '</span>' + (a.url && !a.failed ? '<a href="' + e(a.url) + '" target="_blank" rel="noopener">打开</a>' : '<span style="color:var(--muted);">待下载</span>') + '</div>');
          }
        }
      }
      $('opsFilesList').innerHTML = items.join('') || '<div style="font-size:12px;color:var(--muted);">暂无图片或附件记录</div>';
    }

    if ($('opsBackupList')) {
      const backups = snap.configBackups || [];
      $('opsBackupList').innerHTML = backups.map((b) =>
        '<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;padding:5px 0;border-bottom:1px solid var(--border);font-size:12px;"><span>' + new Date(b.createdAt).toLocaleString() + ' · ' + e(b.reason) + '</span><span class="btn-group"><button type="button" data-ext-op="restore-rules" data-id="' + e(b.id) + '">回滚规则</button><button type="button" class="danger" data-ext-op="restore-all" data-id="' + e(b.id) + '">全量恢复</button></span></div>'
      ).join('') || '<div style="font-size:12px;color:var(--muted);">暂无自动备份</div>';
    }

    if ($('opsDiagBox')) {
      const diag = extState.diagnosticReport;
      $('opsDiagBox').innerHTML = diag
        ? '<pre class="ext-pre">' + e(diag.summaryText) + '</pre>'
        : '<div style="font-size:12px;color:var(--muted);">点击上方按钮生成脱敏诊断报告（不含密钥与个人路径）。</div>';
    }
  }

  function renderExtView() {
    renderCountdownBanner();
    renderOpsSettings();
    const viewEl = $('extView');
    if (!viewEl || !extState.page || !state.snapshot) return;
    const snap = state.snapshot;
    if (extState.page === 'overview') {
      viewEl.innerHTML = renderOverviewHtml(extState.overviewData || snap.overview || { receivedCount: 0, autoRepliedCount: 0, manualHandledCount: 0, pendingDraftCount: 0, riskBlockedCount: 0, autoHandleRate: 0, avgResponseMs: 0, sendSuccessRate: 1, adoptionRate: 1, editRate: 0, thumbsUpCount: 0, thumbsDownCount: 0, dailyTrend: [], assistants: [], topSources: [], failureReasons: [], alerts: [] });
    } else if (extState.page === 'safety') {
      viewEl.innerHTML = renderSafetyHtml(snap);
    } else if (extState.page === 'quality') {
      viewEl.innerHTML = renderQualityHtml(snap);
    } else if (extState.page === 'audit') {
      viewEl.innerHTML = renderAuditHtml(snap);
    }
  }

  function bindExtViews() {
    $('overviewNav')?.addEventListener('click', () => openExtView('overview'));

    const handleAction = async (btn) => {
      const op = btn.dataset.extOp;
      if (!op) return;
      try {
        if (op === 'close') { closeExtView(); return; }
        if (op === 'jump-source') { jumpToSource(btn.dataset.sk); return; }
        if (op === 'jump-review') { jumpToReview(); return; }
        if (op === 'go-overview') { openExtView('overview'); return; }
        if (op === 'jump-audit') { $('settingsView')?.classList.remove('open'); extState.auditFilter = 'all'; openExtView('audit'); return; }
        if (op === 'jump-safety') { extState.safetyTab = 'policy'; openExtView('safety'); return; }
        if (op === 'open-settings') { openSettingsPage('autoreply'); return; }
        if (op === 'open-settings-diag') { openSettingsPage('advanced'); await loadDiagnostics(); return; }
        if (op === 'open-bots-mgmt') { closeExtView(); manage('bots'); return; }
        if (op === 'open-rules-mgmt') { closeExtView(); manage('rules'); return; }
        if (op === 'ov-range') { await loadOverviewRange(Number(btn.dataset.days || 1)); return; }
        if (op === 'audit-filter') { extState.auditFilter = btn.dataset.filter || 'all'; renderExtView(); return; }
        if (op === 'clear-audit') {
          const res = await apiPost('/api/audit/clear', {});
          state.snapshot = res.snapshot;
          showToast('操作记录已清空');
          renderAll();
          return;
        }
        if (op === 's-tab') { extState.safetyTab = btn.dataset.tab || 'policy'; renderExtView(); return; }
        if (op === 'toggle-emergency' || op === 'emergency-off') {
          const enabled = op === 'emergency-off' ? false : !(state.snapshot?.safetyPolicy?.emergencyStop);
          const res = await apiPost('/api/safety/emergency-stop', { enabled });
          state.snapshot = res.snapshot;
          showToast(enabled ? '紧急停止已开启' : '紧急停止已解除');
          renderAll();
          return;
        }
        if (op === 'clear-degraded') {
          const res = await apiPost('/api/safety/clear-degraded', {});
          state.snapshot = res.snapshot;
          showToast('已解除异常降级状态');
          renderAll();
          return;
        }
        if (op === 'cancel-sched') {
          const res = await apiPost('/api/safety/cancel-scheduled', { id: btn.dataset.id });
          state.snapshot = res.snapshot;
          showToast('已撤销自动发送并转入待审草稿');
          renderAll();
          return;
        }
        if (op === 'save-safety') {
          const workDays = Array.from(document.querySelectorAll('input[name="sfWorkDay"]:checked')).map((el) => Number(el.value));
          const splitLines = (v) => String(v || '').split(/[\n,，、]/).map((s) => s.trim()).filter(Boolean);
          const res = await apiPost('/api/safety/policy', {
            whitelistMode: Boolean($('sfWhitelistMode')?.checked),
            whitelist: splitLines($('sfWhitelist')?.value),
            blacklist: splitLines($('sfBlacklist')?.value),
            workHoursEnabled: Boolean($('sfWorkHours')?.checked),
            workDays,
            workStart: $('sfWorkStart')?.value || '09:00',
            workEnd: $('sfWorkEnd')?.value || '18:00',
            offHoursAction: $('sfOffAction')?.value || 'draft_only',
            holidays: splitLines($('sfHolidays')?.value),
            sensitiveCheckEnabled: Boolean($('sfSensitiveOn')?.checked),
            sensitiveKeywords: splitLines($('sfSensitiveWords')?.value),
            maxRepliesPerContactPerHour: Number($('sfMaxHour')?.value || 0),
            consecutiveAutoReplyLimit: Number($('sfConsecutive')?.value || 0),
            sendCountdownSeconds: Number($('sfCountdown')?.value || 0),
            autoDegradeOnErrors: Number($('sfDegradeErr')?.value || 0)
          });
          state.snapshot = res.snapshot;
          showToast('安全策略已保存');
          renderAll();
          return;
        }
        if (op === 'save-style') {
          const res = await apiPost('/api/quality/style', {
            replyStyle: $('qStyle')?.value || 'natural',
            customStylePrompt: $('qCustomStyle')?.value || ''
          });
          state.snapshot = res.snapshot;
          showToast('回复风格已保存');
          renderAll();
          return;
        }
        if (op === 'save-canned') {
          const res = await apiPost('/api/quality/canned/save', {
            title: $('cTitle')?.value || '',
            tags: $('cTags')?.value || '',
            content: $('cContent')?.value || ''
          });
          state.snapshot = res.snapshot;
          extState.showCannedForm = false;
          showToast('快捷回复已保存，可在回复框一键插入');
          renderAll();
          return;
        }
        if (op === 'del-canned') {
          const res = await apiPost('/api/quality/canned/delete', { id: btn.dataset.id });
          state.snapshot = res.snapshot;
          showToast('已删除快捷回复');
          renderAll();
          return;
        }
        if (op === 'save-kb') {
          const res = await apiPost('/api/quality/kb/save', {
            title: $('kbTitle')?.value || '',
            category: $('kbCat')?.value || '常见问题',
            keywords: $('kbKw')?.value || '',
            content: $('kbContent')?.value || ''
          });
          state.snapshot = res.snapshot;
          extState.showKbForm = false;
          showToast('知识库条目已保存');
          renderAll();
          return;
        }
        if (op === 'del-kb') {
          const res = await apiPost('/api/quality/kb/delete', { id: btn.dataset.id });
          state.snapshot = res.snapshot;
          showToast('已删除知识库条目');
          renderAll();
          return;
        }
        if (op === 'run-replay') {
          const res = await apiPost('/api/quality/replay', { limit: 15 });
          extState.replayResults = res.results || [];
          showToast('已完成 ' + extState.replayResults.length + ' 条历史回放（零真实外发）');
          renderExtView();
          return;
        }
        if (op === 'run-diag') { await loadDiagnostics(); showToast('脱敏诊断报告已生成'); return; }
        if (op === 'save-storage') {
          const res = await apiPost('/api/storage/policy', {
            maxSources: Number($('stMaxSrc')?.value || 200),
            maxMessagesPerSource: Number($('stMaxMsg')?.value || 50),
            retentionDays: Number($('stDays')?.value || 0)
          });
          state.snapshot = res.snapshot;
          showToast('存储策略已保存');
          renderAll();
          return;
        }
        if (op === 'clear-media') {
          const res = await apiPost('/api/storage/clear-media', { olderThanDays: 0 });
          state.snapshot = res.snapshot;
          showToast('已清理 ' + (res.deletedCount || 0) + ' 个缓存文件');
          await loadDiagnostics();
          renderAll();
          return;
        }
        if (op === 'export-cfg') {
          const res = await apiGet('/api/config/export');
          extState.exportText = JSON.stringify(res.config || {}, null, 2);
          if ($('cfgJsonBox')) $('cfgJsonBox').value = extState.exportText;
          showToast('已导出脱敏配置 JSON（不含密钥）');
          return;
        }
        if (op === 'create-backup') {
          const res = await apiPost('/api/config/backup', { reason: '手动备份' });
          state.snapshot = res.snapshot;
          showToast('配置备份已创建');
          renderAll();
          return;
        }
        if (op === 'import-cfg') {
          const raw = $('cfgJsonBox')?.value || '';
          const parsed = JSON.parse(raw);
          const res = await apiPost('/api/config/import', { config: parsed });
          state.snapshot = res.snapshot;
          showToast('配置已导入并生效');
          renderAll();
          return;
        }
        if (op === 'restore-rules' || op === 'restore-all') {
          const res = await apiPost('/api/config/restore', { id: btn.dataset.id, rulesOnly: op === 'restore-rules' });
          state.snapshot = res.snapshot;
          showToast(op === 'restore-rules' ? '已回滚路由规则' : '已全量恢复配置备份');
          renderAll();
          return;
        }
      } catch (err) {
        showToast(err.message || '操作失败', 'danger');
      }
    };

    for (const rootId of ['extView', 'countdownBanner', 'settingsView']) {
      $(rootId)?.addEventListener('click', (ev) => {
        const btn = ev.target.closest('[data-ext-op]');
        if (btn) void handleAction(btn);
      });
    }
  }
`
