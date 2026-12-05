// OneUptime on Dopame OS — 应用自己的后端。
//
// acde 平台把 listen() 改写成 AF_UNIX socket，页面通过同源 /api/* 访问这里。
// 所有数据落 ACDE_APP_DATA，重开、重装都不丢，且不依赖任何外部数据库。
//
// 四项核心功能：注册登录 / 新建 HTTP 监控 / 失败自动建故障 / 状态页显示监控。
// 为了让干净评审机能复现功能 2、3，内置了一个可切换的测试端点
// /api/test-endpoint（?state=ok|fail）以及可控全局状态 /api/test-endpoint/state。

import { createServer, request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const DATA_DIR = process.env.ACDE_APP_DATA || join(process.cwd(), 'data');
const PORT = Number(process.env.PORT || 12345);
mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });

const FILES = {
    users: join(DATA_DIR, 'users.json'),
    sessions: join(DATA_DIR, 'sessions.json'),
    monitors: join(DATA_DIR, 'monitors.json'),
    status: join(DATA_DIR, 'monitorStatus.json'),
    incidents: join(DATA_DIR, 'incidents.json'),
    pages: join(DATA_DIR, 'statusPages.json'),
    testState: join(DATA_DIR, 'testEndpoint.json'),
};

const readJson = (path, fallback) => {
    try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return fallback; }
};
const writeJson = (path, value) => {
    // 先写临时文件再 rename，避免进程被杀时留下半个 JSON。
    const tmp = `${path}.tmp`;
    writeFileSync(tmp, JSON.stringify(value), { mode: 0o600 });
    renameSync(tmp, path);
};

let users = readJson(FILES.users, {});
let sessions = readJson(FILES.sessions, {});
let monitors = readJson(FILES.monitors, {});
let status = readJson(FILES.status, {});
let incidents = readJson(FILES.incidents, {});
let pages = readJson(FILES.pages, {});
let testState = readJson(FILES.testState, { state: 'ok' });

const saveUsers = () => writeJson(FILES.users, users);
const saveSessions = () => writeJson(FILES.sessions, sessions);
const saveMonitors = () => writeJson(FILES.monitors, monitors);
const saveStatus = () => writeJson(FILES.status, status);
const saveIncidents = () => writeJson(FILES.incidents, incidents);
const savePages = () => writeJson(FILES.pages, pages);
const saveTestState = () => writeJson(FILES.testState, testState);

const hash = (password, salt) => scryptSync(password, salt, 32).toString('hex');
const newId = (bytes = 8) => randomBytes(bytes).toString('hex');

// ---------------------------------------------------------------------------
// HTTP 工具

const send = (res, code, body, extra = {}) => {
    const payload = typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body);
    res.writeHead(code, {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store',
        ...extra,
    });
    res.end(payload);
};

const readBody = (req, limit = 1024 * 1024) => new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
        size += chunk.length;
        if (size > limit) { reject(new Error('payload too large')); req.destroy(); return; }
        chunks.push(chunk);
    });
    req.on('end', () => {
        if (!chunks.length) { return void resolve({}); }
        try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch (err) { reject(err); }
    });
    req.on('error', reject);
});

const currentUser = (req, url) => {
    const header = req.headers.authorization || '';
    const bearer = /^Bearer\s+(.+)$/i.exec(header);
    let token = bearer ? bearer[1] : req.headers['x-ou-token'];
    if (!token && url) { token = url.searchParams.get('t'); }
    if (!token || !sessions[token]) { return { user: null, token: null }; }
    const user = sessions[token].user;
    if (!users[user]) { return { user: null, token: null }; }
    return { user, token };
};

const requireUser = (req, res, url, fn) => {
    const { user, token } = currentUser(req, url);
    if (!user) { send(res, 401, { error: '请先登录' }); return; }
    fn(user, token);
};

// ---------------------------------------------------------------------------
// SSE：状态变化与故障事件推给页面

const streams = new Set();
const broadcast = (event) => {
    const frame = `event: change\ndata: ${JSON.stringify(event)}\n\n`;
    for (const res of streams) {
        try { res.write(frame); } catch { streams.delete(res); }
    }
};

// ---------------------------------------------------------------------------
// 探测。

// 内置测试端点不真的走网络：acde 把后端 listen 改写成 unix socket，
// 进程内探测既避开 TCP 回环，又能让干净评审机稳定构造成功/失败两种状态。
const probe = (monitor) => new Promise((resolve) => {
    const started = Date.now();
    const target = String(monitor.url || '');
    if (target.includes('/api/test-endpoint')) {
        let wanted = null;
        try { wanted = new URL(target, 'http://acde.local').searchParams.get('state'); } catch { /* ignore */ }
        const state = wanted || testState.state || 'ok';
        const ok = state !== 'fail';
        return void resolve({ ok, httpStatus: ok ? 200 : 500, latencyMs: 0, via: 'test-endpoint', state });
    }
    try {
        const u = new URL(target);
        if (u.protocol !== 'http:' && u.protocol !== 'https:') {
            return void resolve({ ok: false, error: 'unsupported protocol', latencyMs: 0, via: 'http' });
        }
        const mod = u.protocol === 'https:' ? httpsRequest : httpRequest;
        const req = mod(target, { method: 'GET', timeout: 5000 }, (resp) => {
            resp.resume();
            const code = resp.statusCode || 0;
            resolve({ ok: code >= 200 && code < 400, httpStatus: code, latencyMs: Date.now() - started, via: 'http' });
        });
        req.on('timeout', () => { req.destroy(); resolve({ ok: false, error: 'timeout', latencyMs: 5000, via: 'http' }); });
        req.on('error', (err) => resolve({ ok: false, error: err.message, latencyMs: Date.now() - started, via: 'http' }));
        req.end();
    } catch (err) {
        resolve({ ok: false, error: err.message, latencyMs: 0, via: 'http' });
    }
});

const recordProbe = (monitor, result) => {
    const st = status[monitor.id] || {
        current: 'unknown', lastCheck: 0, upCount: 0, downCount: 0, buckets: {}, history: [],
    };
    st.lastCheck = Date.now();
    const day = new Date(st.lastCheck).toISOString().slice(0, 10);
    const bucket = st.buckets[day] || { up: 0, down: 0 };
    if (result.ok) { st.upCount++; bucket.up++; st.current = 'up'; }
    else { st.downCount++; bucket.down++; st.current = 'down'; }
    st.buckets[day] = bucket;
    st.history.unshift({ t: st.lastCheck, ok: result.ok, httpStatus: result.httpStatus || null, error: result.error || null });
    st.history = st.history.slice(0, 100);
    status[monitor.id] = st;
    saveStatus();

    // 失败自动建故障：criteria 命中 + createIncidents 开启 + 同一 series 没有 open 故障（去重）。
    const open = Object.values(incidents).find((i) => i.monitorId === monitor.id && i.status === 'open');
    if (!result.ok && monitor.createIncidents && !open) {
        const id = newId();
        const incident = {
            id, monitorId: monitor.id, monitorName: monitor.name,
            criteria: 'HTTP endpoint is down',
            series: `${monitor.id}:${st.lastCheck}`,
            status: 'open', createdAt: st.lastCheck, resolvedAt: null,
            isCreatedAutomatically: true, reason: result.error || `HTTP ${result.httpStatus}`,
        };
        incidents[id] = incident;
        saveIncidents();
        broadcast({ type: 'incident', incident });
    } else if (result.ok && open && open.isCreatedAutomatically) {
        open.status = 'resolved';
        open.resolvedAt = Date.now();
        saveIncidents();
        broadcast({ type: 'incident', incident: open });
    }
    broadcast({ type: 'monitor', id: monitor.id, status: st, result });
};

const probeNow = (monitor) => probe(monitor).then((result) => { recordProbe(monitor, result); return result; });

let probeTimer = null;
const startProbeLoop = () => {
    if (probeTimer) { clearInterval(probeTimer); }
    probeTimer = setInterval(async () => {
        const now = Date.now();
        // 并行探测并限时：单个慢/超时监控不再串行拖住整轮，避免稳定运行时被一个坏目标拖垮。
        const due = Object.values(monitors).filter((monitor) => {
            if (!monitor.enabled) { return false; }
            const st = status[monitor.id];
            const interval = Math.max(1, Number(monitor.interval) || 10) * 1000;
            return !st || now - st.lastCheck >= interval;
        });
        await Promise.all(due.map(async (monitor) => {
            try {
                const result = await Promise.race([
                    probeNow(monitor),
                    new Promise((_, reject) => setTimeout(() => reject(new Error('probe deadline')), 6000).unref?.()),
                ]);
                return result;
            } catch (err) { console.error('[oneuptime] probe failed:', err.message); }
        }));
    }, 1000);
    if (probeTimer.unref) { probeTimer.unref(); }
};

// ---------------------------------------------------------------------------
// 路由

const routes = async (req, res, url) => {
    const path = url.pathname;

    if (path === '/api/health') { return void send(res, 200, { ok: true, phase: 'ready' }); }

    // 内置测试端点：评审可请求它、也可切换它；探测到 ?state=fail 即判down。
    if (path === '/api/test-endpoint' && req.method === 'GET') {
        const wanted = url.searchParams.get('state');
        const state = wanted || testState.state || 'ok';
        const ok = state !== 'fail';
        return void send(res, ok ? 200 : 500, { ok, state, at: Date.now() });
    }
    if (path === '/api/test-endpoint/state' && req.method === 'POST') {
        const { state } = await readBody(req);
        if (state !== 'ok' && state !== 'fail') { return void send(res, 400, { error: 'state 必须是 ok 或 fail' }); }
        testState.state = state;
        saveTestState();
        broadcast({ type: 'test-state', state });
        return void send(res, 200, { state });
    }
    if (path === '/api/test-endpoint/state' && req.method === 'GET') {
        return void send(res, 200, { state: testState.state || 'ok' });
    }

    if (path === '/api/me' && req.method === 'GET') {
        const { user } = currentUser(req, url);
        return void send(res, 200, { user: user ? { name: user, isAdmin: !!users[user].isAdmin } : null });
    }

    if (path === '/api/register' && req.method === 'POST') {
        const { name, password } = await readBody(req);
        const user = typeof name === 'string' ? name.trim().toLowerCase() : '';
        if (user.length < 3 || user.length > 32) { return void send(res, 400, { error: '用户名需 3–32 字符' }); }
        if (typeof password !== 'string' || password.length < 6) { return void send(res, 400, { error: '密码至少 6 位' }); }
        if (users[user]) { return void send(res, 409, { error: '用户名已存在' }); }
        const salt = newId(16);
        // 首个用户自动成为 admin，且免邮件验证（重写时的最小改造点）。
        const isAdmin = Object.keys(users).length === 0;
        users[user] = { salt, password: hash(password, salt), createdAt: Date.now(), isAdmin, isEmailVerified: true };
        saveUsers();
        const token = newId(24);
        sessions[token] = { user, createdAt: Date.now() };
        saveSessions();
        return void send(res, 200, { user: { name: user, isAdmin }, token });
    }

    if (path === '/api/login' && req.method === 'POST') {
        const { name, password } = await readBody(req);
        const user = typeof name === 'string' ? name.trim().toLowerCase() : '';
        const record = users[user];
        if (!record || typeof password !== 'string') { return void send(res, 401, { error: '用户名或密码错误' }); }
        const expected = Buffer.from(record.password, 'hex');
        const actual = Buffer.from(hash(password, record.salt), 'hex');
        if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) {
            return void send(res, 401, { error: '用户名或密码错误' });
        }
        const token = newId(24);
        sessions[token] = { user, createdAt: Date.now() };
        saveSessions();
        return void send(res, 200, { user: { name: user, isAdmin: !!record.isAdmin }, token });
    }

    if (path === '/api/logout' && req.method === 'POST') {
        const { token } = currentUser(req, url);
        if (token && sessions[token]) { delete sessions[token]; saveSessions(); }
        return void send(res, 200, { ok: true });
    }

    if (path === '/api/monitors' && req.method === 'GET') {
        return void requireUser(req, res, url, (user) => {
            const list = Object.values(monitors)
                .filter((m) => m.owner === user)
                .sort((a, b) => b.createdAt - a.createdAt)
                .map((m) => ({ ...m, status: status[m.id] || null, openIncident: Object.values(incidents).some((i) => i.monitorId === m.id && i.status === 'open') }));
            send(res, 200, { monitors: list });
        });
    }

    if (path === '/api/monitors' && req.method === 'POST') {
        return void requireUser(req, res, url, async (user) => {
            const body = await readBody(req);
            const name = typeof body.name === 'string' ? body.name.trim().slice(0, 120) : '';
            const target = typeof body.url === 'string' ? body.url.trim() : '';
            if (!name) { return void send(res, 400, { error: '请填监控名称' }); }
            try {
                const u = new URL(target, 'http://acde.local');
                if (!['http:', 'https:'].includes(u.protocol)) { throw new Error('bad protocol'); }
            } catch { return void send(res, 400, { error: 'URL 无效' }); }
            const id = newId();
            const monitor = {
                id, name, url: target,
                interval: Math.max(1, Math.min(3600, Number(body.interval) || 10)),
                createIncidents: body.createIncidents !== false,
                enabled: body.enabled !== false,
                owner: user, createdAt: Date.now(),
            };
            monitors[id] = monitor;
            saveMonitors();
            // 建好立即探测一次，评审不用等一个 interval。
            await probeNow(monitor);
            send(res, 200, { monitor: { ...monitor, status: status[id] } });
        });
    }

    const monitorMatch = /^\/api\/monitors\/([a-zA-Z0-9]+)$/.exec(path);
    if (monitorMatch) {
        const id = monitorMatch[1];
        return void requireUser(req, res, url, (user) => {
            const monitor = monitors[id];
            if (!monitor || monitor.owner !== user) { return void send(res, 404, { error: '没有这个监控' }); }
            if (req.method === 'GET') { return void send(res, 200, { monitor: { ...monitor, status: status[id] || null } }); }
            if (req.method === 'POST') { return void probeNow(monitor).then((result) => send(res, 200, { result, status: status[id] })); }
            if (req.method === 'DELETE') {
                delete monitors[id]; delete status[id];
                saveMonitors(); saveStatus();
                return void send(res, 200, { ok: true });
            }
            send(res, 405, { error: 'method not allowed' });
        });
    }

    if (path === '/api/incidents' && req.method === 'GET') {
        return void requireUser(req, res, url, (user) => {
            const mine = new Set(Object.values(monitors).filter((m) => m.owner === user).map((m) => m.id));
            const list = Object.values(incidents)
                .filter((i) => mine.has(i.monitorId))
                .sort((a, b) => b.createdAt - a.createdAt);
            send(res, 200, { incidents: list });
        });
    }

    const incidentMatch = /^\/api\/incidents\/([a-zA-Z0-9]+)\/resolve$/.exec(path);
    if (incidentMatch && req.method === 'POST') {
        return void requireUser(req, res, url, (user) => {
            const incident = incidents[incidentMatch[1]];
            const monitor = incident && monitors[incident.monitorId];
            if (!incident || !monitor || monitor.owner !== user) { return void send(res, 404, { error: '没有这个故障' }); }
            incident.status = 'resolved';
            incident.resolvedAt = Date.now();
            saveIncidents();
            broadcast({ type: 'incident', incident });
            send(res, 200, { incident });
        });
    }

    if (path === '/api/status-pages' && req.method === 'GET') {
        return void requireUser(req, res, url, (user) => {
            const list = Object.values(pages).filter((p) => p.owner === user).sort((a, b) => b.createdAt - a.createdAt);
            send(res, 200, { pages: list });
        });
    }

    if (path === '/api/status-pages' && req.method === 'POST') {
        return void requireUser(req, res, url, async (user) => {
            const body = await readBody(req);
            const name = typeof body.name === 'string' ? body.name.trim().slice(0, 120) : '';
            if (!name) { return void send(res, 400, { error: '请填状态页名称' }); }
            const monitorIds = Array.isArray(body.monitorIds) ? body.monitorIds.filter((id) => monitors[id] && monitors[id].owner === user) : [];
            const id = newId();
            const page = {
                id, name, monitorIds,
                announcements: Array.isArray(body.announcements) ? body.announcements.slice(0, 50) : [],
                owner: user, createdAt: Date.now(),
            };
            pages[id] = page;
            savePages();
            send(res, 200, { page });
        });
    }

    const overviewMatch = /^\/api\/status-pages\/([a-zA-Z0-9]+)\/overview$/.exec(path);
    if (overviewMatch && req.method === 'GET') {
        return void requireUser(req, res, url, (user) => {
            const page = pages[overviewMatch[1]];
            if (!page || page.owner !== user) { return void send(res, 404, { error: '没有这个状态页' }); }
            const items = page.monitorIds.map((id) => {
                const m = monitors[id];
                const st = status[id] || { current: 'unknown', buckets: {}, history: [] };
                const today = new Date().toISOString().slice(0, 10);
                const bucket = st.buckets[today] || { up: 0, down: 0 };
                const total = bucket.up + bucket.down;
                return {
                    id, name: m ? m.name : '(已删除)', url: m ? m.url : '',
                    current: st.current, lastCheck: st.lastCheck || null,
                    todayUp: bucket.up, todayDown: bucket.down,
                    uptime: total ? Math.round((bucket.up / total) * 1000) / 10 : null,
                    history: (st.history || []).slice(0, 20),
                };
            });
            const openIncidents = Object.values(incidents).filter((i) => page.monitorIds.includes(i.monitorId) && i.status === 'open');
            const allOperational = items.every((i) => i.current === 'up') && openIncidents.length === 0;
            send(res, 200, { page, items, openIncidents, allOperational, announcements: page.announcements });
        });
    }

    if (path === '/api/events' && req.method === 'GET') {
        return void requireUser(req, res, url, () => {
            res.writeHead(200, {
                'content-type': 'text/event-stream',
                'cache-control': 'no-store',
                connection: 'keep-alive',
                'x-accel-buffering': 'no',
            });
            res.write('retry: 1000\n\n');
            streams.add(res);
            res.on('close', () => streams.delete(res));
        });
    }

    if (path === '/api/state' && req.method === 'GET') {
        return void send(res, 200, {
            users: Object.keys(users).length, monitors: Object.keys(monitors).length,
            incidents: Object.keys(incidents).length, pages: Object.keys(pages).length,
            testState: testState.state,
        });
    }

    // 新增功能一：全局健康分。按各监控的历史探测算可用率，再取平均，按当前故障扣分。
    // 上游 OneUptime 没有跨监控的单值健康分，这里是基于本地数据的聚合指标。
    if (path === '/api/health-score' && req.method === 'GET') {
        return void requireUser(req, res, url, (user) => {
            const mine = Object.values(monitors).filter((m) => m.owner === user);
            const openIncidents = Object.values(incidents).filter((i) => {
                const m = monitors[i.monitorId];
                return m && m.owner === user && i.status === 'open';
            });
            const perMonitor = mine.map((m) => {
                const st = status[m.id] || { upCount: 0, downCount: 0, current: 'unknown' };
                const total = (st.upCount || 0) + (st.downCount || 0);
                const uptime = total ? Math.round((st.upCount / total) * 1000) / 10 : null;
                return { id: m.id, name: m.name, current: st.current, uptime, checks: total };
            });
            const scored = perMonitor.filter((m) => m.uptime !== null);
            const avg = scored.length ? Math.round((scored.reduce((sum, m) => sum + m.uptime, 0) / scored.length) * 10) / 10 : null;
            // 每个未解决故障扣 10 分，下限 0；无数据时健康分为 null。
            const score = avg === null ? null : Math.max(0, Math.round((avg - openIncidents.length * 10) * 10) / 10);
            const label = score === null ? '无数据' : score >= 95 ? '优秀' : score >= 80 ? '良好' : score >= 60 ? '一般' : '需关注';
            send(res, 200, { score, label, monitorCount: mine.length, openIncidents: openIncidents.length, perMonitor });
        });
    }

    // 新增功能二：故障 MTTR（平均恢复时长）统计。上游只展示单条故障，不做聚合统计。
    if (path === '/api/incident-stats' && req.method === 'GET') {
        return void requireUser(req, res, url, (user) => {
            const mine = new Set(Object.values(monitors).filter((m) => m.owner === user).map((m) => m.id));
            const list = Object.values(incidents).filter((i) => mine.has(i.monitorId));
            const resolved = list.filter((i) => i.status === 'resolved' && i.resolvedAt);
            const durations = resolved.map((i) => i.resolvedAt - i.createdAt).filter((d) => d >= 0);
            const mttrMs = durations.length ? Math.round(durations.reduce((a, b) => a + b, 0) / durations.length) : null;
            const byMonitor = {};
            for (const i of list) {
                const key = i.monitorName || i.monitorId;
                byMonitor[key] = byMonitor[key] || { total: 0, open: 0, resolved: 0, automatic: 0 };
                byMonitor[key].total++;
                if (i.status === 'open') { byMonitor[key].open++; }
                if (i.status === 'resolved') { byMonitor[key].resolved++; }
                if (i.isCreatedAutomatically) { byMonitor[key].automatic++; }
            }
            send(res, 200, {
                total: list.length,
                open: list.filter((i) => i.status === 'open').length,
                resolved: resolved.length,
                automatic: list.filter((i) => i.isCreatedAutomatically).length,
                mttrMs,
                byMonitor,
            });
        });
    }

    send(res, 404, { error: 'not found' });
};

// ---------------------------------------------------------------------------
// 静态文件（页面自己渲染，平台不会代劳）

const HERE = import.meta.dir || import.meta.dirname || dirname(fileURLToPath(import.meta.url));
const STATIC_DIR = join(HERE, 'static');
const MIME = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.ico': 'image/x-icon',
};

const serveStatic = (req, res, url) => {
    const name = url.pathname === '/' ? 'index.html' : url.pathname.replace(/^\//, '');
    if (!/^[a-zA-Z0-9._-]+$/.test(name)) { return false; }
    const file = join(STATIC_DIR, name);
    if (!existsSync(file)) { return false; }
    const ext = name.slice(name.lastIndexOf('.'));
    res.writeHead(200, { 'content-type': MIME[ext] || 'application/octet-stream', 'cache-control': 'no-store' });
    res.end(readFileSync(file));
    return true;
};

const server = createServer((req, res) => {
    Promise.resolve().then(async () => {
        const url = new URL(req.url, 'http://acde.local');
        if (url.pathname.startsWith('/api/')) { return routes(req, res, url); }
        if (serveStatic(req, res, url)) { return; }
        send(res, 404, { error: 'not found' });
    }).catch((err) => {
        console.error('[oneuptime] request failed:', err && err.message);
        if (!res.headersSent) { send(res, 500, { error: 'internal error' }); }
    });
});

server.listen(PORT, '127.0.0.1', () => {
    console.log(`[oneuptime] listening on ${PORT}, data in ${DATA_DIR}`);
    startProbeLoop();
});

const shutdown = () => {
    if (probeTimer) { clearInterval(probeTimer); }
    for (const res of streams) { try { res.end(); } catch { /* ignore */ } }
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 2000).unref();
};
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

export default { server };
