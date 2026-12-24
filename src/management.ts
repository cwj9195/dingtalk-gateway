/** 管理页与消息中心共用主题，窄屏按一列显示，规则编辑独立于实时列表。 */
export const managementCss = `
  .rail { gap: clamp(9px,1vw,18px); justify-content: space-between; flex-wrap: wrap; }
  .rail button { font-size: 14px; }
  #management { flex: 1; overflow: auto; min-height: 0; padding: clamp(14px,3vw,38px); }
  .manage-wrap { max-width: 1120px; margin: auto; display: grid; gap: 18px; min-width: 0; }
  .manage-head, .manage-title { display: flex; align-items: center; flex-wrap: wrap; gap: 10px; justify-content: space-between; }
  #manageBack, #manageBots, #manageQuality, #manageRules, #manageSafety { display: none; }
  .manage-head h2 { font-size: var(--fs-lg); margin: 0; font-weight: 650; }
  .manage-grid { display: grid; grid-template-columns: repeat(auto-fit,minmax(min(100%,315px),1fr)); gap: 14px; align-items: stretch; }
  .manage-item { background: var(--bg-elev); padding: 18px; border-radius: 14px; border: 1px solid var(--border); display: flex; flex-direction: column; gap: 12px; min-width: 0; overflow-wrap: anywhere; }
  .manage-title strong { font-size: var(--fs-md); }
  .manage-item button { max-width: 100%; white-space: normal; overflow-wrap: anywhere; }
  .manage-item .btn-group { margin-top: auto; padding-top: 10px; border-top: 1px solid var(--border); }
  .manage-note, .manage-item small, #rulesDialog small { font-size: var(--fs-sm); color: var(--muted); overflow-wrap: anywhere; }
  .manage-default-card { background: var(--bg-panel); border: 1px solid var(--border); border-radius: 12px; padding: 14px 16px; display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; font-size: var(--fs-sm); }
  .manage-tech-fold { font-size: 12px; color: var(--muted); border-top: 1px dashed var(--border); padding-top: 8px; }
  .manage-tech-fold summary { cursor: pointer; font-weight: 500; }
  #management [aria-pressed="true"] { color: var(--accent-ink); background: var(--accent-soft); }
  #rulesDialog { width: min(620px,96vw); max-height: 92vh; background: var(--bg-elev); color: var(--text); border: 1px solid var(--border); border-radius: 16px; padding: 0; }
  #rulesDialog::backdrop { background: rgba(10,18,30,.45); }
  #rulesDialog form, #rulesDialog fieldset { display: grid; gap: 14px; min-width: 0; margin: 0; border: 0; padding: 0; }
  #rulesDialog form { padding: 20px; }
  #rulesDialog label { display: grid; gap: 5px; min-width: 0; }
  #rulesDialog .rule-pair { display: grid; grid-template-columns: repeat(auto-fit,minmax(min(100%,195px),1fr)); gap: 12px; }
  #ruleResult { white-space: pre-wrap; overflow-wrap: anywhere; padding: 12px; background: var(--accent-soft); border-radius: 10px; }
  #ruleResult:empty { display:none; }
  #rulesDialog .rule-foot { position: sticky; bottom: 0; background: var(--bg-elev); padding: 10px 0; }
`

/** 管理列表与独立试算表单。试算和取消按钮均不会触发保存。 */
export const managementHtml = `
<section id="management" hidden>
  <div class="manage-wrap">
    <div class="ext-tabs" id="manageTabs">
      <button type="button" class="ext-tab" id="manageTabBots">回复助理</button>
      <button type="button" class="ext-tab" id="manageTabRules">回复规则</button>
      <button type="button" class="ext-tab" id="manageTabSafety">安全策略</button>
    </div>
    <div class="manage-head">
      <h2 id="manageHeading"></h2>
      <div class="btn-group">
        <button id="manageBack">‹ 返回消息</button><button id="manageBots">助理管理</button><button id="manageQuality">风格与知识库</button><button id="manageRules">路由规则</button><button id="manageSafety">安全策略与回放</button>
        <input id="manageQuery" type="search" style="width:clamp(150px,20vw,240px)" aria-label="筛选管理列表" placeholder="搜索名称或会话" />
        <button id="manageRefresh">刷新助理</button>
        <button id="manageReplayBtn">测试规则</button>
        <button id="manageRollbackBtn">历史版本</button>
        <button id="testRules">匹配测试</button><button class="primary" id="newRule">新建规则</button>
      </div>
    </div>
    <div id="manageNote" class="manage-note"></div>
    <div id="manageDefaultBanner"></div>
    <div id="manageList" class="manage-grid"></div>
  </div>
</section>
<dialog id="rulesDialog" aria-labelledby="ruleTitle">
  <form id="ruleForm">
    <div class="manage-head"><strong id="ruleTitle"></strong><button type="button" id="ruleCancel">关闭</button></div>
    <fieldset id="ruleFields">
      <div class="rule-pair">
        <label>规则名称<input type="text" id="ruleName" required maxlength="60" placeholder="例如 研发群排期" /></label>
        <label>负责助理<select id="ruleBot" required></select></label>
      </div>
      <div class="rule-pair">
        <label>匹配范围<select id="ruleType"></select></label>
        <label>优先级（越大越优先）<input type="number" id="rulePriority" min="0" max="100" required /></label>
      </div>
      <label>会话 ID 或名称<input type="text" id="ruleChats" placeholder="留空匹配该范围的全部会话" /></label>
      <label>发送人 ID 或昵称<input type="text" id="rulePeople" placeholder="指定发送人时必填" /></label>
      <small>多项用逗号隔开。两栏同时填写时需同时满足。重名会误匹配，建议使用 ID。</small>
      <div class="rule-pair">
        <label>回复方式<select id="ruleMode"></select></label>
        <label>置信度阈值（%）<input type="number" min="40" max="100" step="any" required id="ruleThreshold" /></label>
      </div>
      <label>发送身份<select id="ruleWrite"></select></label>
      <label style="display:block"><input type="checkbox" id="ruleEnabled" /> 启用此规则</label>
      <small id="ruleWarning"></small>
    </fieldset>
    <div class="adv-card">
      <strong>匹配测试</strong>
      <small id="testHint"></small>
      <select id="testSource" aria-label="选择最近会话"></select>
      <div id="customTest" class="rule-pair">
        <select id="testEvent" aria-label="事件类型"><option value="direct">私聊</option><option value="at_me">群聊 @我</option><option value="group">普通群消息</option></select>
        <input id="testChat" type="text" placeholder="会话 ID 或名称" aria-label="测试会话" />
        <input id="testSender" type="text" placeholder="发送人 ID 或昵称" aria-label="测试发送人" />
      </div>
      <button type="button" id="previewRule">查看匹配结果</button>
      <div id="ruleResult" role="status"></div>
    </div>
    <div class="btn-group rule-foot"><button type="submit" class="primary" id="saveRule">保存规则</button>
      <span id="ruleError" role="alert" style="color:var(--danger);overflow-wrap:anywhere"></span></div>
  </form>
</dialog>`

/** 内联到消息中心闭包，复用已鉴权的请求、全局快照和 HTML 转义。 */
export const managementScript = String.raw`
  /** 展示和编辑共用枚举，避免列表与表单文案分歧。 */
  const ruleLabels = {
    ruleType: { direct: '私聊', at_me: '群聊 @我', group: '群聊（含非 @ 消息）', sender: '指定发送人' },
    ruleMode: { draft_only: '人工审核', confidence_threshold: '按置信度', notify_only: '仅通知', auto_reply: '自动直发' },
    ruleWrite: { dws_user: '我的钉钉账号', auto_bot: '机器人优先（按全局设置降级）', dws_bot: '钉钉机器人', stream_webhook: '仅临时 Webhook', user: '个人账号（兼容）' }
  };
  /** 独立记录表单版本，实时推送不替换输入。 */
  let editor = null;
  /** 管理操作在途时禁用重复点击。 */
  let managing = false;

  /** 打开完整管理页面，保留原会话选择。@param page 助理、规则或返回。 */
  function manage(page) {
    if (page && $('settingsView')) $('settingsView').classList.remove('open');
    $('management').hidden = !page;
    const mainEl = document.querySelector('.main');
    if (mainEl) {
      mainEl.hidden = !!page;
      mainEl.style.display = page ? 'none' : '';
    }
    $('management').dataset.page = page;
    $('manageQuery').value = '';
    $('management').scrollTop = 0;
    if (page === 'bots') syncNavActive('botsNav', 'bots:mcp');
    else if (page === 'rules') syncNavActive('botsNav', 'rules:list');
    else if (!page) syncNavActive('inboxNav');
    renderManagement();
  }

  /** 按生效助理归集近期会话，规则按优先级稳定展示。 */
  function renderManagement() {
    if ($('management').hidden || !state.snapshot) return;
    /** 两个页面都从最新服务端快照读数据。 */
    const snap = state.snapshot;
    /** 页面切换只改变列表和可用操作。 */
    const bots = $('management').dataset.page === 'bots';
    /** 搜索不改变服务端顺序。 */
    const query = $('manageQuery').value.trim().toLowerCase();
    $('manageBots').setAttribute('aria-pressed', String(bots));
    $('manageRules').setAttribute('aria-pressed', String(!bots));
    $('manageTabBots')?.classList.toggle('active', bots);
    $('manageTabRules')?.classList.toggle('active', !bots);
    $('manageTabSafety')?.classList.remove('active');
    $('manageRefresh').hidden = !bots;
    $('testRules').hidden = $('newRule').hidden = bots;
    if ($('manageReplayBtn')) $('manageReplayBtn').hidden = bots;
    if ($('manageRollbackBtn')) $('manageRollbackBtn').hidden = bots;
    /** 所有动态名称和属性统一转义。 */
    const e = escapeHtml;
    /** 操作按钮始终携带稳定业务键。@param op 操作。@param key 助理名或规则 ID。@param label 文案。@returns 按钮 HTML。 */
    const action = (op, key, label) => '<button type="button" data-op="' + op + '" data-key="' + e(key) + '"' +
      (managing ? ' disabled' : '') + '>' + e(label) + '</button>';
    /** 保留已配置但本次发现失败的助理，避免把未发现误报为已删除。 */
    const names = new Set([snap.settings.defaultBotName, ...state.orcaBots.map(b => b.name),
      ...snap.bindings.map(r => r.botName), ...snap.sources.filter(s => s.platform !== 'workbuddy').map(s => s.policy?.bot || s.botNameOverride)].filter(Boolean));
    /** WorkBuddy 在网关内同步返回正文，不挂载 Orca Bot 的 MCP。 */
    const wbSources = snap.sources.filter(s => s.platform === 'workbuddy');
    $('manageHeading').textContent = bots ? '回复助理 · ' + (names.size + 1) :
      '回复规则 · ' + snap.bindings.filter(r => r.enabled).length + ' / ' + snap.bindings.length + ' 已启用';
    $('manageNote').textContent = bots ? '管理可用于回复钉钉消息的 AI 助理，可切换默认助理或查看各助理负责的会话。' :
      '为特定私聊、群聊或联系人指定专属助理和回复方式。会话里单独修改的设置优先于通用规则。';
    if ($('manageDefaultBanner')) {
      if (bots) {
        $('manageDefaultBanner').innerHTML = '';
      } else {
        const autoOn = Boolean(snap.settings.autoReplyMasterSwitch);
        const aiTagOn = Boolean(snap.settings.aiTagOnUserFallback);
        const defBot = snap.settings.defaultBotName || '钉钉对外助理';
        $('manageDefaultBanner').innerHTML =
          '<div class="manage-default-card">' +
            '<div><strong>当前默认策略（始终生效）</strong><div style="margin-top:4px;color:var(--muted);">' +
              '未命中下方自定义规则时，私聊和群聊 @我 默认由 <strong>' + e(defBot) + '</strong> 处理 · 全局自动回复：' +
              (autoOn ? '<span class="badge success">已开启</span>' : '<span class="badge warning">已关闭（转待审核）</span>') +
              ' · AI 标识：' + (aiTagOn ? '<span class="badge accent">已开启</span>' : '<span class="badge">未开启</span>') +
            '</div></div>' +
            '<button type="button" id="manageOpenAutoReply">调整默认策略</button>' +
          '</div>';
        if ($('manageOpenAutoReply')) {
          $('manageOpenAutoReply').onclick = () => openSettingsPage('autoreply');
        }
      }
    }
    /** 只更新列表，不触碰正在编辑的规则。 */
    const cards = [];
    if (bots) {
      if (['WorkBuddy', ...wbSources.map(s => s.chatName)].join(' ').toLowerCase().includes(query)) {
        cards.push('<article class="manage-item"><div class="manage-title"><strong>WorkBuddy</strong>' +
          '<span class="badge">本机桥接</span></div><small>在私聊或群聊的会话设置中选择平台、检测连接。无需挂载 Orca 回复工具。</small>' +
          '<div>负责近期会话 ' + wbSources.length + ' 个</div>' +
          (wbSources.length ? '<div class="btn-group">' + wbSources.map(s => action('source', s.sourceKey,
            (s.chatType === 'direct' ? '私聊 · ' : '群聊 · ') + (s.chatName || s.senderName))).join('') + '</div>' : '') + '</article>');
      }
      for (const name of names) {
        /** 当前发现信息，缺失时保留历史关联。 */
        const bot = state.orcaBots.find(item => item.name === name);
        /** 仅展示实际绑定到此助理的近期来源。 */
        const sources = snap.sources.filter(s => s.platform !== 'workbuddy' && s.policy?.bot === name);
        /** 已配置的规则独立于当前是否存在会话。 */
        const rules = snap.bindings.filter(r => r.botName === name);
        if (![name, bot?.specialty, ...sources.map(s => s.chatName), ...rules.map(r => r.name || r.id)]
            .join(' ').toLowerCase().includes(query)) continue;
        /** 工具检测错误与未挂载状态分别展示，技术细节折叠呈现。 */
        const mcp = snap.botMcpStatus?.[name];
        const statusBadge = !bot
          ? '<span class="badge warning">未发现</span>'
          : bot.paused
            ? '<span class="badge warning">已暂停</span>'
            : mcp?.mounted
              ? '<span class="badge success">可正常回复</span>'
              : '<span class="badge warning">通道待连接</span>';
        /** 标记默认值并禁用重复切换。 */
        const primary = name === snap.settings.defaultBotName;
        cards.push('<article class="manage-item"><div class="manage-title"><strong>' + e(name) +
          '</strong><div class="btn-group">' + statusBadge + (primary ? '<span class="badge accent">默认助理</span>' : '') + '</div></div>' +
          '<small>' + e(bot?.specialty || '暂无职责说明') + '</small><div>负责近期会话 ' + sources.length +
          ' 个 · 关联规则 ' + rules.length + ' 条</div>' +
          (sources.length ? '<div class="btn-group">' + sources.map(s => action('source', s.sourceKey,
            (s.chatType === 'direct' ? '私聊 · ' : '群聊 · ') + (s.chatName || s.senderName))).join('') + '</div>' : '') +
          (rules.length ? '<small>关联规则：' + e(rules.map(r => (r.name || r.id) + (r.enabled ? '' : '（停用）')).join('、')) + '</small>' : '') +
          '<details class="manage-tech-fold"><summary>技术连接状态（' + e(mcp?.error ? '检测失败' : mcp?.mounted ? 'MCP 已挂载' : mcp ? 'MCP 未挂载' : '未检测') + '）</summary>' +
            '<div style="margin-top:6px;">引擎：' + e(bot?.agent || '未知') + (mcp?.detail ? ' · ' + e(mcp.detail) : '') + (mcp?.error ? ' · ' + e(mcp.error) : '') + '</div>' +
            '<div class="btn-group" style="margin-top:8px;border:0;padding:0;">' + action('check', name, '检测连接') + (mcp?.mounted ? '' : action('attach', name, '连接回复工具')) + '</div>' +
          '</details>' +
          (!primary && bot && !bot.paused ? '<div class="btn-group">' + action('default', name, '设为默认助理') + '</div>' : '') + '</article>');
      }
    } else {
      for (const r of [...snap.bindings].sort((a,b) => (b.priority || 0) - (a.priority || 0))) {
        /** 列表同时呈现范围、身份和回复方式，不能只看规则名。 */
        const scope = [ruleLabels.ruleType[r.matchType], ...r.allowedConversations, ...r.allowedSenders].join(' · ');
        if (![r.name || r.id, r.botName, scope].join(' ').toLowerCase().includes(query)) continue;
        cards.push('<article class="manage-item"><div class="manage-title"><strong>' + e(r.name || r.id) +
          '</strong><span class="badge ' + (r.enabled ? 'success' : '') + '">' + (r.enabled ? '已启用' : '已停用') +
          '</span></div><small>优先级 ' + (r.priority || 0) + ' · ' + e(scope) + '</small><div>' + e(r.botName) +
          ' · ' + e(ruleLabels.ruleMode[r.replyMode]) + (r.replyMode === 'confidence_threshold' ? ' ' + Math.round(r.confidenceThreshold*100) + '%' : '') +
          '</div><small>' + e(ruleLabels.ruleWrite[r.writeMode]) + '</small><div class="btn-group">' +
          action('edit', r.id, '编辑与测试') + action('toggle', r.id, r.enabled ? '停用' : '启用') + action('delete', r.id, '删除') + '</div></article>');
      }
    }
    $('manageList').innerHTML = cards.join('') || '<div class="empty">' +
      (query ? '没有匹配结果' : '还没有自定义回复规则。上方「当前默认策略」已自动生效；如需为特定群聊或联系人单独配置，点击右上角「新建规则」。') + '</div>';
  }

  /** @param rule 表单或即将启用的规则。@returns 需在生效前告知用户的影响。 */
  function ruleWarning(rule) {
    return [
      rule.matchType === 'group' ? '启用群聊规则会让 dws 订阅全部群消息，随后按条件筛选。' : '',
      rule.matchType === 'sender' ? '指定发送人不会额外订阅普通群消息。' : '',
      rule.replyMode === 'auto_reply' ? '自动直发跳过置信度阈值。' : '',
      rule.writeMode === 'auto_bot' && state.snapshot.settings.allowUserFallback ? '机器人失败时可能使用个人账号。' : ''
    ].filter(Boolean).join(' ');
  }

  /** @param id 条件输入框。@returns 去空的精确匹配值。 */
  function ruleValues(id) {
    return $(id).value.split(/[,，\n]+/).map(v => v.trim()).filter(Boolean);
  }

  /** @returns 当前未保存的版本，测试与保存共用转换。 */
  function readRule() {
    return { id: editor.id, name: $('ruleName').value.trim(), botName: $('ruleBot').value,
      matchType: $('ruleType').value, priority: Number($('rulePriority').value),
      allowedConversations: ruleValues('ruleChats'), allowedSenders: ruleValues('rulePeople'),
      replyMode: $('ruleMode').value, writeMode: $('ruleWrite').value,
      confidenceThreshold: Number($('ruleThreshold').value)/100, enabled: $('ruleEnabled').checked };
  }

  /** 清除旧测试结果，避免将其误认为当前表单的预测。 */
  function ruleChanged() {
    editor.sequence++;
    $('ruleResult').textContent = $('ruleError').textContent = '';
    $('customTest').hidden = !!$('testSource').value;
    $('ruleThreshold').disabled = $('ruleMode').value !== 'confidence_threshold';
    $('rulePeople').required = $('ruleType').value === 'sender';
    $('ruleWarning').textContent = ruleWarning(readRule());
  }

  /** @param rule 选中的规则，新建时为空。@param testing 是否只测试已保存规则。 */
  function openRule(rule, testing = false) {
    /** 打开时锁定版本，后续实时推送不覆盖表单。 */
    const snap = state.snapshot;
    editor = { id: rule?.id || '', version: JSON.stringify(snap.bindings), testing, sequence: 0 };
    $('ruleTitle').textContent = testing ? '测试当前规则' : rule ? '编辑规则' : '新建规则';
    $('ruleFields').disabled = $('ruleFields').hidden = $('saveRule').hidden = testing;
    $('ruleName').value = rule?.name || rule?.id || '';
    $('ruleBot').innerHTML = buildBotOptionsHtml(rule?.botName || snap.settings.defaultBotName, false);
    $('ruleType').value = rule?.matchType || 'direct';
    $('ruleMode').value = rule?.replyMode || 'draft_only';
    $('ruleWrite').value = rule?.writeMode || (snap.settings.writePrimaryMode === 'bot_first' ? 'auto_bot' : 'dws_user');
    $('ruleChats').value = (rule?.allowedConversations || []).join(', ');
    $('rulePeople').value = (rule?.allowedSenders || []).join(', ');
    $('rulePriority').value = rule?.priority || 0;
    $('ruleThreshold').value = Number(((rule?.confidenceThreshold ?? snap.settings.defaultConfidenceThreshold)*100).toFixed(8));
    $('ruleEnabled').checked = !!rule?.enabled;
    $('testHint').textContent = (testing ? '使用已启用的规则。' : '假设当前规则已启用，其余规则不变。') +
      '最近会话含单独覆盖，手填只测通用规则。不调用助理，不发消息。';
    $('testSource').innerHTML = '<option value="">手动输入条件</option>' + snap.sources.map(s =>
      '<option value="' + escapeHtml(s.sourceKey) + '">' + escapeHtml((s.chatName || s.senderName) + ' · ' + s.senderName) + '</option>').join('');
    $('testChat').value = $('testSender').value = '';
    $('testEvent').value = rule?.matchType === 'sender' ? 'direct' : rule?.matchType || 'direct';
    ruleChanged();
    $('rulesDialog').showModal();
  }

  /** @param rule 可选草稿。@returns 后端使用实际匹配器得出的预测。 */
  function preview(rule) {
    return apiPost('/api/rules/preview', { rule, sourceKey: $('testSource').value, eventType: $('testEvent').value,
      conversation: $('testChat').value, sender: $('testSender').value });
  }

  /** @param rule 待保存规则。@param version 打开编辑器时的规则版本。@returns 是否已确认保存。 */
  async function saveRule(rule, version) {
    /** 启用前检查范围覆盖，确认时固定提交对象。 */
    const result = rule.enabled ? await apiPost('/api/rules/preview', {rule, eventType: 'direct'}) : null;
    if (!rule.enabled && state.snapshot.bindings.some(r => r.id === rule.id && r.enabled) &&
        !window.confirm('停用「' + (rule.name || rule.id) + '」？后续消息将重新匹配，可能改为自动回复。')) return false;
    if (rule.enabled && !window.confirm(['启用「' + (rule.name || rule.id) + '」并保存？',
        ruleLabels.ruleType[rule.matchType] + ' → ' + rule.botName + ' · ' + ruleLabels.ruleMode[rule.replyMode],
        '会话：' + (rule.allowedConversations.join('、') || '不限') + ' · 发送人：' + (rule.allowedSenders.join('、') || '不限'),
        '身份：' + ruleLabels.ruleWrite[rule.writeMode] + (rule.replyMode === 'confidence_threshold' ? ' · 阈值 ' + Math.round(rule.confidenceThreshold * 100) + '%' : ''),
        ruleWarning(rule), result.conflicts.length ? '可能重叠：' + result.conflicts.join('、') : ''].filter(Boolean).join('\n'))) return false;
    state.snapshot = (await apiPost('/api/rules/save', {rule, version})).snapshot;
    return true;
  }

  /** 绑定一次管理页操作，动态列表通过稳定业务键响应点击。 */
  function bindManagement() {
    for (const [id, labels] of Object.entries(ruleLabels)) {
      $(id).innerHTML = Object.entries(labels).map(([key, label]) => '<option value="' + key + '">' + label + '</option>').join('');
    }
    $('botsNav').onclick = $('manageBots').onclick = () => { closeExtView(); manage('bots'); };
    if ($('manageTabBots')) $('manageTabBots').onclick = () => { closeExtView(); manage('bots'); };
    if ($('manageTabRules')) $('manageTabRules').onclick = () => { closeExtView(); manage('rules'); };
    if ($('manageTabSafety')) $('manageTabSafety').onclick = () => { $('management').hidden = true; extState.safetyTab = 'policy'; openExtView('safety'); };
    if ($('manageReplayBtn')) $('manageReplayBtn').onclick = () => { $('management').hidden = true; extState.safetyTab = 'replay'; openExtView('safety'); };
    if ($('manageRollbackBtn')) $('manageRollbackBtn').onclick = () => { $('management').hidden = true; extState.safetyTab = 'rollback'; openExtView('safety'); };
    if ($('rulesNav')) $('rulesNav').onclick = () => { closeExtView(); manage('rules'); };
    $('manageRules').onclick = () => { closeExtView(); manage('rules'); };
    $('manageQuality').onclick = () => { $('management').hidden = true; openSettingsPage('autoreply'); };
    $('manageSafety').onclick = () => { $('management').hidden = true; extState.safetyTab = 'policy'; openExtView('safety'); };
    $('manageBack').onclick = () => manage('');
    $('manageQuery').oninput = renderManagement;
    $('newRule').onclick = () => openRule(null);
    $('testRules').onclick = () => openRule(null, true);
    $('ruleCancel').onclick = () => $('rulesDialog').close();
    $('rulesDialog').oncancel = event => { if (managing) event.preventDefault(); };
    $('rulesDialog').onclose = () => { editor = null; };
    $('ruleForm').oninput = ruleChanged;
    $('ruleForm').onchange = ruleChanged;
    /** 预览使用临时数据，过时回执不刷新当前表单。 */
    $('previewRule').onclick = async () => {
      /** 忽略已关闭、已编辑或被后续测试替换的结果。 */
      const active = editor;
      /** 同一次编辑中只有最后一次测试可以更新展示。 */
      const seq = ++active.sequence;
      $('ruleResult').textContent = '正在试算…';
      try {
        /** 列出所有候选及实际策略，避免误读规则被其他覆盖的情况。 */
        const res = await preview(active.testing ? undefined : readRule());
        if (editor !== active || active.sequence !== seq) return;
        $('ruleResult').textContent = ['胜出规则 · ' + (res.winner || '未命中'), res.status, ...res.lines,
          res.matches.length > 1 ? '同时匹配 · ' + res.matches.join('、') : '',
          res.conflicts.length ? '条件可能重叠 · ' + res.conflicts.join('、') : '',
          res.needsGroup ? '没有启用群聊规则，dws 不订阅普通群消息。' : ''].filter(Boolean).join('\n');
      } catch (err) { if (editor === active && active.sequence === seq) $('ruleResult').textContent = err.message; }
    };
    /** 只允许显式保存当前编辑器，不让试算更改持久化状态。 */
    $('ruleForm').onsubmit = async event => {
      event.preventDefault();
      if (managing || editor.testing) return;
      /** 校验空白名称和全空条件，避免误保存通用规则。 */
      const rule = readRule();
      if (!rule.name || ($('ruleChats').value.trim() && !rule.allowedConversations.length) ||
          ($('rulePeople').value.trim() && !rule.allowedSenders.length)) {
        $('ruleError').textContent = '请检查名称和名单内容'; return;
      }
      managing = true;
      $('ruleFields').disabled = $('saveRule').disabled = $('ruleCancel').disabled = true;
      try {
        if (await saveRule(rule, editor.version)) {
          $('rulesDialog').close();
          showToast('规则已保存');
        }
      } catch (err) { $('ruleError').textContent = err.message; }
      finally {
        managing = false;
        $('ruleFields').disabled = $('saveRule').disabled = $('ruleCancel').disabled = false;
        renderAll();
      }
    };
    /** 助理页只刷新 Orca 列表和工具状态，无需扫描企业机器人。 */
    $('manageRefresh').onclick = async () => {
      $('manageRefresh').disabled = true;
      try {
        /** 发现失败时保留上一次成功的列表，并提示失败。 */
        const result = await apiPost('/api/bots/refresh', {includeDingTalk:false});
        state.snapshot = result.snapshot;
        state.orcaBots = result.orcaBots;
        renderAll();
        showToast(result.orcaError || '助理列表已刷新', result.orcaError ? 'warning' : 'success');
      } catch (err) { showToast(err.message, 'danger'); }
      finally { $('manageRefresh').disabled = false; }
    };
    /** 所有配置写入均由用户点击触发，完成前不接受重复操作。 */
    $('manageList').onclick = async event => {
      /** 从当前快照按稳定键定位，不能按搜索后的下标写回。 */
      const button = event.target.closest('[data-op]');
      if (!button || managing) return;
      /** 点击时固定操作和对象。 */
      const {op, key} = button.dataset;
      /** 当前可见规则对应的乐观锁版本。 */
      const version = JSON.stringify(state.snapshot.bindings);
      /** 修改操作使用最新完整记录。 */
      const rule = state.snapshot.bindings.find(r => r.id === key);
      if (op === 'edit') return openRule(rule);
      if (op === 'source') {
        manage('');
        state.sourceType = '';
        $('assistantFilter').value = $('modeFilter').value = '';
        $('sourceSearch').value = state.search = '';
        document.querySelector(state.snapshot.sources.find(s => s.sourceKey === key)?.archived ? '[data-filter="archived"]' : '[data-filter="all"]').click();
        state.selectedSourceKey = key;
        state.selectedDraftId = '';
        selectView(false);
        document.querySelector('.main').classList.add('reading');
        return;
      }
      managing = true;
      renderManagement();
      try {
        if (op === 'toggle') {
          if (!await saveRule({...rule, enabled: !rule.enabled}, version)) return;
        } else if (op === 'delete') {
          if (!window.confirm('删除规则「' + (rule.name || rule.id) + '」？后续消息将重新匹配其他规则或默认策略。')) return;
          state.snapshot = (await apiPost('/api/rules/delete', {id: key, version})).snapshot;
        } else if (op === 'default') {
          if (!window.confirm('将「' + key + '」设为全局默认助理？')) return;
          state.snapshot = (await apiPost('/api/settings', {defaultBotName: key})).snapshot;
        } else {
          if (op === 'attach' && !window.confirm('为「' + key + '」挂载钉钉网关 MCP？')) return;
          state.snapshot = (await apiPost(op === 'check' ? '/api/bots/mcp-status' : '/api/bots/mcp-attach', {botName:key})).snapshot;
        }
        showToast(op === 'check' ? '已更新检测结果' : '已更新');
      } catch (err) { showToast(err.message, 'danger'); }
      finally { managing = false; renderAll(); }
    };
  }
`
