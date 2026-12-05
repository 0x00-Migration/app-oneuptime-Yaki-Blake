// OneUptime on Dopame OS — 前端。
// 所有功能都在应用页内完成，走同源 /api/*；后端把数据落 ACDE_APP_DATA。
// 总管（manager agent）通过 acde:actions 调用同一套函数，覆盖四项核心任务。

import { actions } from 'acde:actions';

const state = { user: null, monitors: [], incidents: [], pages: [], view: 'auth', stream: null, overviewId: null };

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => Array.from(document.querySelectorAll(sel));

const TOKEN_KEY = 'ou_token';
const token = {
    get: () => localStorage.getItem(TOKEN_KEY) || '',
    set: (v) => v ? localStorage.setItem(TOKEN_KEY, v) : localStorage.removeItem(TOKEN_KEY),
};

const api = async (path, options = {}) => {
    const headers = {};
    if (options.body) { headers['content-type'] = 'application/json'; }
    const held = token.get();
    if (held) { headers['x-ou-token'] = held; }
    const res = await fetch(path, {
        credentials: 'same-origin',
        ...options,
        headers,
        body: options.body ? JSON.stringify(options.body) : undefined,
    });
    const data = await res.json().catch(() => ({}));
    if (res.status === 401) { state.user = null; token.set(''); }
    if (!res.ok) { throw new Error(data.error || `请求失败 (${res.status})`); }
    return data;
};

const toast = (msg) => {
    const el = $('#toast');
    el.textContent = msg;
    el.hidden = false;
    clearTimeout(toast._t);
    toast._t = setTimeout(() => { el.hidden = true; }, 2600);
};

const setView = (view) => {
    state.view = view;
    for (const el of $$('.view')) { el.hidden = true; }
    const map = { auth: '#view-auth', monitors: '#view-monitors', incidents: '#view-incidents', statuspages: '#view-statuspages', health: '#view-health' };
    if (map[view]) { $(map[view]).hidden = false; }
    $('#nav').hidden = !state.user;
    $('#logout').hidden = !state.user;
    for (const btn of $$('#nav button[data-view]')) { btn.classList.toggle('active', btn.dataset.view === view); }
};

// ---------------------------------------------------------------------------
// 账号

const refreshUser = async () => {
    const { user } = await api('/api/me');
    state.user = user;
    $('#uname').textContent = user ? `${user.name}${user.isAdmin ? ' · 管理员' : ''}` : '';
    setView(user ? 'monitors' : 'auth');
    if (user) { await loadAll(); subscribe(); }
};

const doRegister = async (name, password) => {
    const result = await api('/api/register', { method: 'POST', body: { name, password } });
    token.set(result.token || '');
    await refreshUser();
    return result.user;
};

const doLogin = async (name, password) => {
    const result = await api('/api/login', { method: 'POST', body: { name, password } });
    token.set(result.token || '');
    await refreshUser();
    return result.user;
};

const doLogout = async () => {
    try { await api('/api/logout', { method: 'POST' }); } catch { /* ignore */ }
    token.set('');
    state.user = null;
    if (state.stream) { state.stream.close(); state.stream = null; }
    setView('auth');
};

// ---------------------------------------------------------------------------
// 监控 / 故障 / 状态页

const badge = (text, kind) => {
    const span = document.createElement('span');
    span.className = `badge ${kind || 'neutral'}`;
    span.textContent = text;
    return span;
};

const loadMonitors = async () => {
    const { monitors } = await api('/api/monitors');
    state.monitors = monitors;
    const list = $('#monitor-list');
    list.textContent = '';
    $('#monitor-empty').hidden = monitors.length > 0;
    for (const m of monitors) {
        const li = document.createElement('li');
        li.dataset.id = m.id;
        const name = document.createElement('span');
        name.className = 'name';
        name.textContent = m.name;
        const url = document.createElement('span');
        url.className = 'url';
        url.textContent = m.url;
        const st = m.status ? m.status.current : 'unknown';
        li.append(name, url, badge(st === 'up' ? '正常' : st === 'down' ? '故障' : '未检查', st === 'up' ? 'up' : st === 'down' ? 'down' : 'neutral'));
        if (m.openIncident) { li.append(badge('有未解决故障', 'open')); }
        const check = document.createElement('button');
        check.type = 'button';
        check.textContent = '立即检查';
        check.addEventListener('click', () => checkMonitor(m.id));
        const del = document.createElement('button');
        del.type = 'button';
        del.textContent = '删除';
        del.addEventListener('click', async () => {
            await api(`/api/monitors/${m.id}`, { method: 'DELETE' });
            await loadAll();
        });
        li.append(check, del);
        list.append(li);
    }
    // 状态页的监控勾选项跟着监控列表走。
    const field = $('#page-monitors');
    field.textContent = '';
    const legend = document.createElement('legend');
    legend.textContent = '关联的监控';
    field.append(legend);
    for (const m of monitors) {
        const label = document.createElement('label');
        const cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.value = m.id;
        cb.checked = !!state.newPageSelection?.has(m.id);
        cb.addEventListener('change', () => {
            state.newPageSelection = state.newPageSelection || new Set();
            if (cb.checked) { state.newPageSelection.add(m.id); } else { state.newPageSelection.delete(m.id); }
        });
        label.append(cb, document.createTextNode(m.name));
        field.append(label);
    }
};

const createMonitor = async (body) => {
    const result = await api('/api/monitors', { method: 'POST', body });
    await loadAll();
    return result.monitor;
};

const checkMonitor = async (id) => {
    const result = await api(`/api/monitors/${id}`, { method: 'POST' });
    await loadAll();
    return result;
};

const checkAll = async () => {
    for (const m of state.monitors) { await checkMonitor(m.id); }
};

const loadIncidents = async () => {
    const { incidents } = await api('/api/incidents');
    state.incidents = incidents;
    const list = $('#incident-list');
    list.textContent = '';
    $('#incident-empty').hidden = incidents.length > 0;
    for (const i of incidents) {
        const li = document.createElement('li');
        li.dataset.id = i.id;
        const name = document.createElement('span');
        name.className = 'name';
        name.textContent = i.monitorName || i.monitorId;
        const reason = document.createElement('span');
        reason.className = 'url';
        reason.textContent = `${i.criteria} · ${i.reason || ''}`;
        li.append(name, reason, badge(i.status === 'open' ? '未解决' : '已解决', i.status === 'open' ? 'open' : 'ok'));
        if (i.status === 'open') {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.textContent = '标记解决';
            btn.addEventListener('click', async () => {
                await api(`/api/incidents/${i.id}/resolve`, { method: 'POST' });
                await loadAll();
            });
            li.append(btn);
        }
        list.append(li);
    }
};

const loadPages = async () => {
    const { pages } = await api('/api/status-pages');
    state.pages = pages;
    const list = $('#page-list');
    list.textContent = '';
    $('#page-empty').hidden = pages.length > 0;
    for (const p of pages) {
        const li = document.createElement('li');
        li.dataset.id = p.id;
        const name = document.createElement('span');
        name.className = 'name';
        name.textContent = p.name;
        const meta = document.createElement('span');
        meta.className = 'url';
        meta.textContent = `${p.monitorIds.length} 个监控`;
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.textContent = '查看状态页';
        btn.addEventListener('click', () => viewStatusPage(p.id));
        li.append(name, meta, btn);
        list.append(li);
    }
};

const createPage = async (body) => {
    const result = await api('/api/status-pages', { method: 'POST', body });
    state.newPageSelection = new Set();
    await loadAll();
    await viewStatusPage(result.page.id);
    return result.page;
};

const viewStatusPage = async (id) => {
    const data = await api(`/api/status-pages/${id}/overview`);
    state.overviewId = id;
    const box = $('#overview');
    box.hidden = false;
    box.textContent = '';
    const title = document.createElement('h3');
    title.textContent = data.page.name;
    const overall = document.createElement('div');
    overall.className = 'overall';
    overall.textContent = data.allOperational ? '● 所有系统运行正常' : '● 部分系统故障';
    overall.style.color = data.allOperational ? 'var(--ok)' : 'var(--bad)';
    box.append(title, overall);
    for (const item of data.items) {
        const row = document.createElement('div');
        row.className = 'card';
        const name = document.createElement('strong');
        name.textContent = item.name;
        const st = badge(item.current === 'up' ? '正常' : item.current === 'down' ? '故障' : '未检查', item.current === 'up' ? 'up' : item.current === 'down' ? 'down' : 'neutral');
        const rate = document.createElement('span');
        rate.className = 'muted';
        rate.textContent = item.uptime === null ? '今日无数据' : `今日可用率 ${item.uptime}%`;
        const bar = document.createElement('div');
        bar.className = 'uptime-bar';
        for (const point of item.history.slice(0, 30).reverse()) {
            const seg = document.createElement('i');
            if (!point.ok) { seg.className = 'bad'; }
            seg.title = new Date(point.t).toLocaleString();
            bar.append(seg);
        }
        row.append(name, ' ', st, ' ', rate, bar);
        box.append(row);
    }
    for (const inc of data.openIncidents) {
        const row = document.createElement('p');
        row.className = 'error';
        row.textContent = `未解决故障：${inc.monitorName} — ${inc.reason || inc.criteria}`;
        box.append(row);
    }
};

// 新增功能一：全局健康分渲染。
const loadHealthScore = async () => {
    const data = await api('/api/health-score');
    const scoreEl = $('#health-score');
    scoreEl.textContent = data.score === null ? '—' : `${data.score}%`;
    const labelEl = $('#health-label');
    labelEl.textContent = data.label;
    labelEl.className = `badge ${data.score !== null && data.score >= 80 ? 'ok' : data.score !== null ? 'open' : 'neutral'}`;
    $('#health-meta').textContent = `${data.monitorCount} 个监控 · ${data.openIncidents} 个未解决故障`;
    const list = $('#health-permonitor');
    list.textContent = '';
    for (const m of data.perMonitor) {
        const li = document.createElement('li');
        const name = document.createElement('span');
        name.className = 'name';
        name.textContent = m.name;
        const rate = document.createElement('span');
        rate.className = 'muted';
        rate.textContent = m.uptime === null ? '无数据' : `可用率 ${m.uptime}% · ${m.checks} 次检查`;
        li.append(name, rate, badge(m.current === 'up' ? '正常' : m.current === 'down' ? '故障' : '未检查', m.current === 'up' ? 'up' : m.current === 'down' ? 'down' : 'neutral'));
        list.append(li);
    }
    return data;
};

// 新增功能二：故障 MTTR 统计渲染。
const loadIncidentStats = async () => {
    const data = await api('/api/incident-stats');
    const el = $('#incident-stats');
    const mttr = data.mttrMs === null ? '—' : data.mttrMs < 1000 ? `${data.mttrMs} ms` : `${Math.round(data.mttrMs / 1000)} 秒`;
    el.textContent = `共 ${data.total} 条故障：${data.open} 未解决 / ${data.resolved} 已解决 / ${data.automatic} 条自动创建。平均恢复时长（MTTR）${mttr}。`;
    return data;
};

const loadAll = async () => {
    await Promise.all([loadMonitors(), loadIncidents(), loadPages()]);
    const testState = await api('/api/test-endpoint/state');
    $('#test-current').textContent = testState.state;
    if (state.view === 'health') { await Promise.all([loadHealthScore(), loadIncidentStats()]); }
};

// 切到健康分视图时刷新聚合数据。
const refreshHealth = async () => { await Promise.all([loadHealthScore(), loadIncidentStats()]); };

const setTestState = async (value) => {
    const res = await api('/api/test-endpoint/state', { method: 'POST', body: { state: value } });
    await loadAll();
    return res.state;
};

// SSE：后端探测到状态变化/新故障时刷新页面。
const subscribe = () => {
    if (state.stream) { return; }
    if (!state.user) { return; }
    const stream = new EventSource(`/api/events?t=${encodeURIComponent(token.get())}`);
    stream.addEventListener('change', () => { loadAll().catch(() => {}); if (state.overviewId) { viewStatusPage(state.overviewId).catch(() => {}); } });
    state.stream = stream;
};

// ---------------------------------------------------------------------------
// 事件绑定

$('#btn-register').addEventListener('click', async () => {
    try {
        await doRegister($('#auth-name').value.trim(), $('#auth-password').value);
        $('#auth-error').hidden = true;
        $('#auth-form').reset();
    } catch (err) { $('#auth-error').textContent = err.message; $('#auth-error').hidden = false; }
});
$('#btn-login').addEventListener('click', async () => {
    try {
        await doLogin($('#auth-name').value.trim(), $('#auth-password').value);
        $('#auth-error').hidden = true;
        $('#auth-form').reset();
    } catch (err) { $('#auth-error').textContent = err.message; $('#auth-error').hidden = false; }
});
$('#logout').addEventListener('click', () => doLogout());
for (const btn of $$('#nav button[data-view]')) {
    btn.addEventListener('click', () => {
        setView(btn.dataset.view);
        if (btn.dataset.view === 'statuspages') { loadPages().catch(() => {}); }
        if (btn.dataset.view === 'health') { refreshHealth().catch(() => {}); }
    });
}
$('#monitor-form').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    try {
        await createMonitor({
            name: $('#mon-name').value.trim(),
            url: $('#mon-url').value.trim(),
            interval: Number($('#mon-interval').value) || 10,
            createIncidents: $('#mon-incidents').checked,
        });
        $('#mon-name').value = '';
        toast('监控已创建');
    } catch (err) { toast(err.message); }
});
for (const btn of $$('[data-test-state]')) {
    btn.addEventListener('click', async () => { await setTestState(btn.dataset.testState); toast(`测试接口已设为 ${btn.dataset.testState}`); });
}
$('#btn-check-all').addEventListener('click', async () => { await checkAll(); toast('已检查全部监控'); });
$('#page-form').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    try {
        const monitorIds = $$('#page-monitors input:checked').map((cb) => cb.value);
        await createPage({ name: $('#page-name').value.trim(), monitorIds });
        $('#page-name').value = '';
        toast('状态页已创建');
    } catch (err) { toast(err.message); }
});

// ---------------------------------------------------------------------------
// 总管动作：与人点界面走同一套函数

const ok = (output) => ({ ok: true, output });
const fail = (code, message) => ({ error: { code, message } });
// 每个动作统一返回 {ok, output} 或 {error}；auth=false 的动作不需要先登录。
const guard = (fn, auth = true) => async (args = {}) => {
    try {
        if (auth && !state.user) { throw new Error('请先登录'); }
        return ok(await fn(args));
    } catch (err) {
        return fail('failed', err && err.message ? err.message : String(err));
    }
};

actions.handle('get_state', guard(() => ({
    user: state.user ? state.user.name : null,
    view: state.view,
    monitorCount: state.monitors.length,
    incidentCount: state.incidents.length,
    pageCount: state.pages.length,
})));

actions.handle('register', guard(async (args) => {
    if (!args.name || !args.password) { throw new Error('name 和 password 必填'); }
    const user = await doRegister(args.name, args.password);
    return { user: user.name, isAdmin: !!user.isAdmin };
}, false));
actions.handle('login', guard(async (args) => {
    if (!args.name || !args.password) { throw new Error('name 和 password 必填'); }
    const user = await doLogin(args.name, args.password);
    return { user: user.name };
}, false));
actions.handle('logout', guard(async () => { await doLogout(); return { user: null }; }));

actions.handle('create_monitor', guard(async (args) => {
    const m = await createMonitor({
        name: args.name, url: args.url,
        interval: Number(args.interval) || 10,
        createIncidents: args.createIncidents !== false,
    });
    return { id: m.id, name: m.name, url: m.url, status: m.status ? m.status.current : 'unknown' };
}));
actions.handle('list_monitors', guard(() => ({
    monitors: state.monitors.map((m) => ({ id: m.id, name: m.name, url: m.url, status: m.status ? m.status.current : 'unknown' })),
})));
actions.handle('check_monitor', guard(async (args) => {
    const res = await checkMonitor(args.id);
    return { result: res.result, current: res.status ? res.status.current : 'unknown' };
}));
actions.handle('set_test_endpoint', guard(async (args) => {
    if (args.state !== 'ok' && args.state !== 'fail') { throw new Error('state 必须是 ok 或 fail'); }
    return { state: await setTestState(args.state) };
}, false));

actions.handle('list_incidents', guard(() => ({
    incidents: state.incidents.map((i) => ({
        id: i.id, monitorName: i.monitorName, status: i.status,
        isCreatedAutomatically: i.isCreatedAutomatically, createdAt: i.createdAt,
    })),
})));
actions.handle('create_status_page', guard(async (args) => {
    const p = await createPage({ name: args.name, monitorIds: args.monitorIds || [] });
    return { id: p.id, name: p.name, monitorIds: p.monitorIds };
}));
actions.handle('view_status_page', guard(async (args) => {
    await viewStatusPage(args.id);
    return { id: args.id, overview: $('#overview').innerText };
}));

// 新增功能的动作：和「健康分」视图用同一套加载函数。
actions.handle('get_health_score', guard(async () => {
    const data = await loadHealthScore();
    return { score: data.score, label: data.label, monitorCount: data.monitorCount, openIncidents: data.openIncidents };
}));
actions.handle('get_incident_stats', guard(async () => {
    const data = await loadIncidentStats();
    return { total: data.total, open: data.open, resolved: data.resolved, automatic: data.automatic, mttrMs: data.mttrMs };
}));

// 启动：用已有 token 恢复会话。
if (token.get()) { refreshUser().catch(() => { token.set(''); setView('auth'); }); } else { setView('auth'); }
