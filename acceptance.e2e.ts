// 四项核心功能，按评审的方式从页面点出来：打字、点按钮、读 DOM，不绕过界面直接调接口。
//
//   acdev test                 # headless
//   acdev test --headed        # 看着它跑
//   acdev test --vm            # Dopame OS guest（需要宿主 /dev/kvm）
//
// 每条测试开自己的随机账号，互不干扰，可并行也可单独跑（-t "自动创建故障"）。

import { test, expect, describe } from 'acdev/test';
import { randomBytes } from 'node:crypto';

const PASSWORD = 'secret123';
const account = () => 'ou' + randomBytes(4).toString('hex');

const monitorsHeading = (app) => app.getByRole('heading', { name: 'HTTP 监控' });
const nameInput = (app) => app.locator('#auth-form input[name=name]');
const passInput = (app) => app.locator('#auth-form input[name=password]');

const signUp = async (app, name) => {
    await nameInput(app).fill(name);
    await passInput(app).fill(PASSWORD);
    await app.getByRole('button', { name: '注册', exact: true }).click();
    await expect(monitorsHeading(app)).toBeVisible();
    await expect(app.locator('#uname')).toContainText(name);
};

const signIn = async (app, name) => {
    await nameInput(app).fill(name);
    await passInput(app).fill(PASSWORD);
    await app.getByRole('button', { name: '登录', exact: true }).click();
    await expect(monitorsHeading(app)).toBeVisible();
};

const toMonitors = async (app) => {
    await app.getByRole('button', { name: '监控', exact: true }).click();
    await expect(monitorsHeading(app)).toBeVisible();
};

const addMonitor = async (app, name) => {
    await toMonitors(app);
    await app.locator('#mon-name').fill(name);
    await app.locator('#mon-url').fill('http://localhost/api/test-endpoint');
    await app.getByRole('button', { name: '新建监控' }).click();
    await expect(app.locator('#monitor-list li').filter({ hasText: name })).toHaveCount(1);
};

describe('oneuptime', () => {
    test('注册登录，退出再登录后监控仍在', async ({ app }) => {
        const name = account();
        await signUp(app, name);
        await addMonitor(app, '重登测试监控');

        await app.getByRole('button', { name: '退出登录' }).click();
        await expect(app.getByRole('heading', { name: '登录或注册' })).toBeVisible();
        await signIn(app, name);

        await expect(app.locator('#monitor-list li').filter({ hasText: '重登测试监控' })).toHaveCount(1);
        await expect(app.locator('#uname')).toContainText(name);
    });

    test('新建对测试接口的 HTTP 监控并显示状态', async ({ app }) => {
        await signUp(app, account());
        await addMonitor(app, '测试接口监控');

        const row = app.locator('#monitor-list li').filter({ hasText: '测试接口监控' });
        await expect(row).toContainText('/api/test-endpoint');
        await expect(row.locator('.badge')).toHaveCount(1);
        // 建好即探测一次，内置测试接口默认 ok，所以这里应显示「正常」。
        await expect(row.locator('.badge')).toContainText('正常');
    });

    test('监控失败时自动创建故障，恢复后自动解决', async ({ app }) => {
        await signUp(app, account());
        await addMonitor(app, '会自动建故障的监控');

        // 把内置测试接口切到 fail，立即检查，故障应自动出现且未解决。
        await app.locator('button[data-test-state=fail]').click();
        await expect(app.locator('#test-current')).toHaveText('fail');
        await app.getByRole('button', { name: '立即检查全部' }).click();

        await app.getByRole('button', { name: '故障', exact: true }).click();
        await expect(app.getByRole('heading', { name: '故障', exact: true })).toBeVisible();
        const row = app.locator('#incident-list li').filter({ hasText: '会自动建故障的监控' });
        await expect(row).toHaveCount(1, { timeout: 8000 });
        await expect(row).toContainText('未解决');

        // 恢复为 ok 再检查，同一条故障应自动标记为已解决（去重：没有新建第二条）。
        await toMonitors(app);
        await app.locator('button[data-test-state=ok]').click();
        await app.getByRole('button', { name: '立即检查全部' }).click();
        await app.getByRole('button', { name: '故障', exact: true }).click();
        await expect(app.locator('#incident-list li').filter({ hasText: '会自动建故障的监控' })).toHaveCount(1);
        await expect(app.locator('#incident-list li').first()).toContainText('已解决');
    });

    test('建状态页显示关联的监控与其状态', async ({ app }) => {
        await signUp(app, account());
        await addMonitor(app, '状态页里的监控');

        await app.getByRole('button', { name: '状态页', exact: true }).click();
        await expect(app.getByRole('heading', { name: '状态页', exact: true })).toBeVisible();
        await app.locator('#page-name').fill('服务状态');
        await app.locator('#page-monitors input[type=checkbox]').check();
        await app.getByRole('button', { name: '新建状态页' }).click();

        const overview = app.locator('#overview');
        await expect(overview).toBeVisible();
        await expect(overview).toContainText('服务状态');
        await expect(overview).toContainText('状态页里的监控');
        await expect(overview.locator('.overall')).toContainText('所有系统运行正常');
        await expect(app.locator('#page-list li').filter({ hasText: '服务状态' })).toHaveCount(1);
    });

    test('新功能：全局健康分显示各监控可用率与分值', async ({ app }) => {
        await signUp(app, account());
        await addMonitor(app, '健康分里的监控');
        await app.getByRole('button', { name: '健康分', exact: true }).click();
        await expect(app.getByRole('heading', { name: '健康分与故障统计' })).toBeVisible();
        await expect(app.locator('#health-score')).toContainText('%');
        await expect(app.locator('#health-meta')).toContainText('1 个监控');
        await expect(app.locator('#health-permonitor')).toContainText('健康分里的监控');
        await expect(app.locator('#health-permonitor')).toContainText('可用率');

        // 造一个自动故障后健康分应下降，并标出未解决故障数。
        await toMonitors(app);
        await app.locator('button[data-test-state=fail]').click();
        await app.getByRole('button', { name: '立即检查全部' }).click();
        await app.getByRole('button', { name: '健康分', exact: true }).click();
        await expect(app.locator('#health-meta')).toContainText('1 个未解决故障');
        const downScore = parseInt(await app.locator('#health-score').textContent(), 10);
        expect(downScore).toBeLessThan(100);
        // 测试端点是全局状态，必须恢复 ok，避免污染后续用例。
        await toMonitors(app);
        await app.locator('button[data-test-state=ok]').click();
    });

    test('新功能：故障 MTTR 统计反映自动建单与恢复', async ({ app }) => {
        await signUp(app, account());
        await addMonitor(app, '统计里的监控');
        // 造一个自动建单的故障再恢复，统计应显示 1 条已解决、1 条自动创建。
        await app.locator('button[data-test-state=fail]').click();
        await app.getByRole('button', { name: '立即检查全部' }).click();
        await app.getByRole('button', { name: '故障', exact: true }).click();
        await expect(app.locator('#incident-list li').filter({ hasText: '统计里的监控' })).toHaveCount(1, { timeout: 8000 });
        await toMonitors(app);
        await app.locator('button[data-test-state=ok]').click();
        await app.getByRole('button', { name: '立即检查全部' }).click();

        await app.getByRole('button', { name: '健康分', exact: true }).click();
        const stats = app.locator('#incident-stats');
        await expect(stats).toContainText('共 1 条故障');
        await expect(stats).toContainText('1 条自动创建');
        await expect(stats).toContainText('平均恢复时长');
    });
});
