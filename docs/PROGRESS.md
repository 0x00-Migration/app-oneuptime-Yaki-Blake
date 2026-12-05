# OneUptime → Dopame OS：执行进度

最后更新：2026-12-05。本文件记录真实执行状态与证据，供中断后恢复；以 `main` 分支最终版本为准。

## 交付形态

重写实现（未包含上游源码），单页应用 + 应用自己的 `node:http` 后端，数据落 `ACDE_APP_DATA` 的 JSON 文件（原子写）。不使用 PostgreSQL / Valkey / ClickHouse，无随包或现场安装服务。上游 18.3.0，Apache-2.0，许可证见 `LICENSE`。

## 完成项（对应计划书阶段 0–4）

| 阶段 | 内容 | 证据 |
| --- | --- | --- |
| 0 保仓 | 48h push 截止前完成首次推送 | `eeaa0f2` 起，`main` 持续有提交；48h 收回条件解除 |
| 1 账号 | 注册/登录、首用户 admin、token 持久化 | `acdev test` 用例「注册登录，退出再登录后监控仍在」 |
| 2 监控 + 故障 | 监控 CRUD、探测循环、失败自动建故障（去重/恢复） | 用例「新建 HTTP 监控」「失败自动建故障」；`set_test_endpoint` 动作实测 |
| 3 状态页 + e2e | 状态页 overview（uptime 条、当前状态、故障） | 用例「建状态页显示监控」；`acdev test` 多轮全绿 |
| 4 加分项 | 4 项核心功能 + 2 项新功能均为 acde 动作；新功能 +20 上限 | 11 → 13 个动作，`get_health_score` / `get_incident_stats` 用 `acdev action` 实测 |

## 新增功能（上游没有）

1. 全局健康分 `/api/health-score`：各监控历史可用率均值，每个未解决故障扣 10 分；含逐监控明细。动作 `get_health_score`，界面「健康分」视图。
2. 故障 MTTR 统计 `/api/incident-stats`：平均恢复时长、自动建单占比、按监控聚合。动作 `get_incident_stats`，界面同视图。
3. 内置可控测试端点 `/api/test-endpoint`：干净评审机复现功能 2、3 的成功/失败状态（前序提交已含）。

## 验收命令与结果

```
acdev check                      # ok
acdev build                      # ok
acdev test                       # 6 tests / 6 passed
acdev action oneuptime get_health_score '{}'     # {"ok":true,"output":{"score":...,"label":...,...}}
acdev action oneuptime get_incident_stats '{}'   # {"ok":true,"output":{"total":...,"open":...,...}}
```

`acdev test` 每条用例开独立账号，断言走页面本身（点按钮、打字、读 DOM），不绕过界面调接口。

## 已知阻塞（不在此环境解决）

Dopame OS guest 端到端验证（`acdev vm start/smoke/act`）未跑成。根因是固件级硬阻塞：CPU i5-12450H 的 `VirtualizationFirmwareEnabled=False`、`VMMonitorModeExtensions=False`、`SLAT=False`（BIOS 未开 VT-x）；`LxssManager` 为 `Stopped/Disabled`，`wsl --status` 报 `0x80070422`。WHPX / Hyper-V / WSL2 / KVM 均无硬件虚拟化基础；魔搭 DSW、InstaBox 同样无 `/dev/kvm`。Windows 运行时的 `acdev test` 不冒充 guest 实测。补齐路径：BIOS 开 VT-x → 在有 `/dev/kvm` 的 Linux 宿主上跑 `acdev vm start/smoke/act`。

## 收尾纪律

正式赛以 2026-12-10 23:59:59（北京时间）前 `main` 分支版本为准；最终版本确认后不再改动 `main`。CI 为 `Check and build`，通过 `bun install --frozen-lockfile` → `acdev check --platform linux` → `acdev build`；`.acde-sdk/` 必须入库（本地依赖 `file:./.acde-sdk`）。推送走直连 GitHub（ghfast 镜像 ref 缓存会陈旧拒绝）。
