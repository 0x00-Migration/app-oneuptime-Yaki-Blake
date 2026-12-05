# OneUptime

OneUptime 在 Dopame OS 上的应用：注册登录、对接口的 HTTP 监控、监控失败自动建故障、状态页显示监控状态。

## Upstream（来源与许可证）

迁移自 [OneUptime](https://github.com/OneUptime/oneuptime)，上游版本 tag `v18.3.0`（社区版代码为 Apache-2.0，`ee/` 企业版不在本次迁移范围内，随包不含）。

上游是 6 套前端 + 6 容器（PostgreSQL / Valkey / ClickHouse / app / probe / ingress）+ 20 余个原生模块的微服务系统，最低 8 GB 内存、Node >= 26，与 Dopame OS 单应用、单 socket 的模型不匹配。因此本应用是**重写实现**：只对齐上游的功能语义（首个账号自动 admin、criteria 命中自动建 Incident 并去重、状态页读 monitor 的状态时间线），**未包含任何上游源码**。许可证见 [LICENSE](LICENSE)（Apache-2.0）。

## Changes

本应用是**重写实现**：没有 `upstream/` 子模块，也没有 `patches/`。上游 OneUptime 是 6 套前端 + 6 容器（PostgreSQL / Valkey / ClickHouse / app / probe / ingress）+ 20 余个原生模块的微服务系统（最低 8 GB 内存、Node ≥ 26），与 Dopame OS 单应用、单 AF_UNIX socket 的模型不匹配，无法原样打包。因此按上游功能语义重写。相对上游的关键改动（含原因）：

| 改动 | 为什么 | 对应实现 |
| --- | --- | --- |
| 六容器微服务 → 单 Node 后端 | 平台只给一个应用、一个 AF_UNIX socket，不能起多容器 | `server.js`（`node:http`）；对应迁移提交 `eeaa0f2` |
| PostgreSQL / Valkey / ClickHouse → `ACDE_APP_DATA` JSON 文件 | 无随包服务许可、无现场安装依赖；平台只提供该持久目录 | `server.js` 的原子写 JSON；对应迁移提交 `eeaa0f2` |
| 独立 probe 进程 → 后端内探测循环 | 同上，采用单进程模型 | `startProbeLoop`；对应迁移提交 `eeaa0f2`，加固提交 `b5e1c32` |
| 邮件验证 / OAuth / 规则引擎 / 通知渠道 → 首个账号直接 admin、criteria 命中自动建故障 | 需要自有 key 的第三方服务不属于本次核心功能 | `server.js`；对应迁移提交 `eeaa0f2` |

## Services

- **随包服务**：无。应用服务为自带 `server.js`（Node `node:http`；项目工具链固定 Bun `1.4.5`，guest 运行时使用 Dopame OS 提供的 Node），账号、监控 CRUD、探测循环、故障、状态页、SSE 全由它提供；页面通过同源 `/api/*` 与 `EventSource` 连接，后端由平台映射到 AF_UNIX socket。
- **现场安装服务**：无。不使用 PostgreSQL / Valkey / ClickHouse，数据落 `ACDE_APP_DATA`（见“数据”章节），只依赖 Dopame OS 自带的 Node/Bun 运行时。
- **对外通信**：仅 HTTP 监控探测（对 `http(s)://` 目标发 GET，200–399 判正常）；指向内置 `/api/test-endpoint` 时为进程内判定，不产生真实网络流量。

## 形态与通信方式

平台给应用页一个 document，后端 `server.js` 由平台以 unix socket 方式运行，页面用同源 `/api/*` 访问它，不经过网络端口：

```
server.js            node:http 后端：账号、监控 CRUD、探测循环、故障、状态页 API、SSE、静态文件
static/index.html    单页骨架：登录、监控、故障、状态页四个视图
static/app.js        前端：视图切换、表单、SSE 订阅、状态渲染、acde:actions
static/app.css       样式
```

`entry` 为 `/`，后端 `listen()` 由平台改写为 AF_UNIX socket；`backend.files` 把 `static/` 三个文件带进包，后端从 `import.meta.dir || import.meta.dirname || dirname(fileURLToPath(import.meta.url))` 旁边的 `static/` 读取。

## Checking the core features（四项核心功能怎么验）

1. **注册登录**：打开应用 → 填用户名密码 → 点「注册」进入 HTTP 监控页；点「退出登录」再登录，此前建的监控都还在。首个注册的账号显示「管理员」。
2. **新建 HTTP 监控**：在 HTTP 监控页填名称、URL（默认 `http://localhost/api/test-endpoint`）、间隔 → 点「新建监控」，列表出现该监控且立即探测，默认显示「正常」。
3. **监控失败自动建故障**：点「设为失败 (fail)」→ 点「立即检查全部」→ 切到「故障」视图，出现一条「未解决」故障，监控行显示「有未解决故障」；再设回 ok 并检查，同一条故障变为「已解决」，不会新建第二条。
4. **建状态页显示监控**：切到「状态页」→ 填名称、勾选监控 → 点「新建状态页」，下方概览显示「所有系统运行正常」、各监控当前状态与今日可用率；有未解决故障时显示故障条。

内置测试接口 `/api/test-endpoint` 是本迁移新增的能力（`?state=ok|fail` 直接返回 200/500，另可用 `/api/test-endpoint/state` 切换全局状态）：干净评审机上没有外部测试端点，用它才能稳定复现功能 2、3 的成功与失败两种状态。

## 开发

```sh
acdev check          # 配置自检
acdev dev            # 起运行时，改文件自动重建
acdev build          # 出包
acdev test           # 六项验收（四项核心 + 两项新功能），一条命令
```

`acdev test` 跑 `acceptance.e2e.ts`：注册登录、新建监控、自动建故障、状态页、健康分、故障 MTTR 统计各一条（6/6），每条开自己的账号。断言走页面本身，点按钮、打字、读 DOM，不绕过界面直接调接口。

## Manager AI（应用动作：总管可操作 / 可调用）

四项核心功能与两项新功能都声明成了「应用动作」，总管把它们当工具调用，页面用 `acde:actions` 的 `handle()` 实现，和人点界面走同一套状态与函数。本地自测：`acdev action oneuptime <动作> '<参数 JSON>'`。

| 动作 | 核心任务 | 测试数据 | 预期结果 |
| --- | --- | --- | --- |
| `register` | ①注册登录 | `{"name":"agenttest1","password":"secret123"}` | 返回 user，界面进 HTTP 监控页 |
| `login` / `logout` | ①退出再登录 | `{"name":"agenttest1","password":"secret123"}` / `{}` | 登录后有 user；退出后 user=null |
| `create_monitor` | ②新建监控 | `{"name":"测试接口","url":"http://localhost/api/test-endpoint"}` | 返回 id 与初始状态，列表出现 |
| `list_monitors` / `check_monitor` | ②状态与立即探测 | `{}` / `{"id":"<上一步 id>"}` | 列出监控；探测后返回 current 状态 |
| `set_test_endpoint` | ②③构造失败 | `{"state":"fail"}` / `{"state":"ok"}` | 内置测试接口切换，配合 check_monitor 触发故障 |
| `list_incidents` | ③自动建故障 | `{}` | 返回故障列表，自动建的单 `isCreatedAutomatically=true` |
| `create_status_page` | ④建状态页 | `{"name":"服务状态","monitorIds":["<监控 id>"]}` | 返回状态页 id |
| `view_status_page` | ④查看概览 | `{"id":"<状态页 id>"}` | 返回各监控状态、可用率与未解决故障 |
| `get_health_score` | 新功能：全局健康分 | `{}` | 返回 score/label/monitorCount/openIncidents，界面进健康分页 |
| `get_incident_stats` | 新功能：故障 MTTR 统计 | `{}` | 返回 total/open/resolved/automatic/mttrMs |
| `get_state` | 辅助：查当前状态 | `{}` | 返回 user/view/监控数/故障数/状态页数 |

## 数据

全部落在 `ACDE_APP_DATA`，天然满足「数据持久」：

```
users.json          用户名 → { salt, password(scrypt), createdAt, isAdmin }
sessions.json       token → { user, createdAt }
monitors.json       id → { name, url, interval, createIncidents, enabled, owner }
monitorStatus.json  id → { current, lastCheck, buckets[日→up/down], history }
incidents.json      id → { monitorId, criteria, status=open/resolved, isCreatedAutomatically }
statusPages.json    id → { name, monitorIds[], announcements[], owner }
```

登录成功后后端返回 token，前端存 `localStorage`，每次请求走 `x-ou-token` 头（平台页面不保留后端下发的 cookie）；`EventSource` 不能带头，事件流用 `?t=` 传 token。JSON 采用「先写临时文件再 rename」的原子写，避免进程中断留下半个文件。

## AI tools（用了哪些 AI 工具）

- 编码与排障：DeepSeek Harness（DSH）作为主会话框架，配合其多模型路由做代码生成与推理。
- 平台工具链：`acdev` 1.2.3（`check` / `dev` / `build` / `test` / `action` / `eval`）。
- 说明：以上为本应用实际使用的工具，可按会话记录核对。

## New features（相对上游的新功能）

上游 OneUptime 没有以下能力，属本次迁移新增：

| 新功能 | 为什么加 | 验证步骤 |
| --- | --- | --- |
| 内置可控测试端点 `/api/test-endpoint` | 干净评审机没有外部 HTTP 测试端点，否则功能 2、3 的失败场景无法稳定触发 | 浏览器访问 `/api/test-endpoint?state=ok` 返回 200、`?state=fail` 返回 500；应用内把监控 URL 指向它，切 fail 后立即检查 → 自动建故障 |
| 一键切换端点状态（`set_test_endpoint` 动作 + 界面按钮） | 让评审和管理器 agent 不必改配置就能构造成功/失败两种状态 | `acdev action oneuptime set_test_endpoint '{"state":"fail"}'` 返回 `{"ok":true,"output":{"state":"fail"}}`，配合 `check_monitor` 触发故障，再切回 ok 自动解决 |
| 全局健康分（`/api/health-score` + 「健康分」视图） | 上游只逐条展示监控，没有跨监控的单值健康度；这里按各监控历史可用率取均值，每个未解决故障扣 10 分 | 建一个指向测试端点的监控并探测 → 点「健康分」→ 显示 `100% / 优秀`，下方列出该监控可用率；切测试端点 fail 并建出故障后健康分下降 |
| 故障 MTTR 统计（`/api/incident-stats`） | 上游只显示单条故障，不聚合恢复时长；这里给出平均恢复时长与自动建单占比 | 造一条自动故障再恢复 → 点「健康分」→ MTTR 卡显示 `共 1 条故障 … 1 条自动创建 … 平均恢复时长`；`acdev action oneuptime get_incident_stats '{}'` 返回同口径 JSON |

## 与原版的差异 / 已知问题

- 这是重写实现，不含上游源码；登录免邮件验证码（首个账号直接 admin），失败告警只做「自动建故障 + SSE 广播」，不含上游的规则引擎、通知渠道与 ClickHouse 指标。
- HTTP 监控只判状态码 200–399 为正常，不做上游的关键字 / JSON / 证书过期等高级判据；指向内置测试端点时为进程内判定，不产生真实网络流量。
- 依赖 `acdev vm start` 建立连接，而本机 WHPX 无法设置 CPUID leaf 7，报 `the guest CPU lacks avx, avx2, fma, xsave`，所以**Dopame OS guest 里的同一套流程未跑成**。根因是**固件级硬阻塞**，不是平台或工具问题：只读核对 `Get-CimInstance Win32_Processor` 得 `VirtualizationFirmwareEnabled=False`、`VMMonitorModeExtensions=False`、`SecondLevelAddressTranslationExtensions=False`（CPU 为 12th Gen i5-12450H，硬件支持 VT-x 但 BIOS 未开启）；WSL2 依赖服务 `LxssManager` 为 `Stopped/Disabled`，`wsl --status` 报 `0x80070422`。因此 WHPX / Hyper-V / WSL2 / KVM 全部没有硬件虚拟化基础。另试过魔搭 DSW（vmx|svm=0）、InstaBox（无 `/dev/kvm`），同样不可行。六项功能（四项核心 + 两项新功能）在 Windows 运行时用 `acdev test` 逐项验过（6/6 通过），`acdev check` / `acdev build` 通过，两名新动作 `get_health_score` / `get_incident_stats` 已用 `acdev action` 实测返回预期 JSON。**不把 Windows 实测写成 guest 实测。** 要补 guest 验证，需在 BIOS 打开 VT-x 后用一台 `ls -l /dev/kvm` 有设备节点的 Linux 宿主跑 `acdev vm start/smoke/act`。
