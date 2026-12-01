# 匿名使用统计

沿用轻羽（MiaoYanEditor）的 TelemetryDeck Ingest v2 协议，不增加 SDK 依赖。

## 接入发布

源码中的 `AppID` 默认值为 `""`，不保存实际 App ID。与轻羽使用相同的环境变量名 `VITE_TELEMETRYDECK_APP_ID`，在本仓库配置同名 GitHub Actions Secret。桌面、Android、iOS 和 Docker 的 Release 流程从 Secret 读取该值，并调用带 `--release` 的补丁准备步骤；只有这个步骤会生成供当前发布编译使用的 `kernel/telemetry/app_id.go`。未传 `--release`、变量未配置或值为空时，不生成 ID 配置文件、不上报、不生成匿名标识；普通构建即使环境中已有该变量，也不会注入。

本地正式 Release 构建（包括 Harmony）时，在现有解锁和轻羽云补丁之后执行，再运行对应平台原生打包命令：

```sh
VITE_TELEMETRYDECK_APP_ID='<思源的 App ID>' bash scripts/apply-telemetry.sh <上游源码目录> --release
```

统计在 Go 内核初始化和统一同步结果函数接入；同一内核的多个窗口或浏览器连接共用统计身份。源码补丁以 v3.8.12 为验证基准，后续上游升级仍须检查补丁兼容性。

新构建发送的事件固定使用 `isTestMode: false`，在 TelemetryDeck 正式数据视图查看。现有 `artifacts/macos-telemetry-test/` 下的旧测试包仍使用测试模式；本次配置调整不会改变已经编译好的二进制，也不会迁移历史测试事件。Release 准备目录包含生成的 ID 文件，仅用于当前发布构建，不作为日常开发源码复用；该生成文件已由 `.gitignore` 排除。

`appdev/siyuan-unlock` 仓库已配置 `VITE_TELEMETRYDECK_APP_ID` Secret。开发源码中不保存实际值。四种构建配置（普通构建携带变量、Release 未设置变量、Release 变量为空、Release 有效 ID）均已通过补丁应用与实际 Go 编译后的本地收包检查；仅最后一种产生正式模式事件。四个平台的工作流结构检查和脚本 ShellCheck 已通过。

## 看哪些数据

| 指标 | TelemetryDeck 查询口径 |
| --- | --- |
| 使用量 | 所选时间范围内全部事件的匿名用户去重数 |
| 启动用户 | `type = app.launched` 的匿名用户去重数 |
| 云同步用户 | `type = feature.sync.completed` 的匿名用户去重数 |
| 各云同步服务使用量 | 同步事件按 `siyuan.sync.provider` 分组，再按匿名用户去重 |

服务类型为 `qingyu`（轻羽云）、`siyuan`（官方云）、`s3`、`webdav`；本地文件同步不计入云同步。仅启用同步、登录账号或同步失败都不计为成功使用。成功检查云端但没有文件变化的同步也计入。

人数实际是匿名安装数，不能跨设备去重，也不关联登录账号。同一人使用多台设备会多计；删除本地标识、重装或重置容器也可能产生新身份。常驻 Docker 内核的访问人数不能由此推算。启动事件只在启动时产生，连续多天不重启且没有云同步的使用不会形成每日活跃事件。各服务的去重数不能直接相加，因为同一安装可能使用过多个服务。

## 数据边界和关闭方式

- 本地使用加密随机数生成 32 字节标识，保存在内核 `HomeDir/.config/siyuan/telemetry.id`，文件权限为 `0600`；不进入笔记或云同步目录。发送前以 App ID 隔离并做 SHA-256 哈希，不使用现有设备 ID。
- 仅发送事件名、匿名哈希、应用版本、操作系统、运行容器类型，以及同步事件的服务类型。不发送笔记内容、账号、邮箱、设备名、路径、云端地址、同步目录、凭据或错误信息。
- 请求发送至 `https://nom.telemetrydeck.com/v2/`。接收服务会看到网络连接来源 IP；本项目不会将 IP 放入事件负载。
- 匿名统计默认启用，设置页不展示统计开关或说明。底层配置 `system.telemetryDisabled` 默认值为 `false`；已有手动关闭配置仍有效。关闭后不创建新标识，已经发出的请求和历史统计不会被撤回。
- 同一进程内，同类事件按 UTC 日期去重，同步事件再按服务类型区分。网络发送异步进行，超时 5 秒，不跟随重定向；失败静默丢弃，后续事件可以重试，不阻塞启动或同步。离线事件不持久化，因此统计可能少计。

## 定向检查

```sh
GO111MODULE=off go test -race ./patches/telemetry
bash -n scripts/apply-telemetry.sh
SIYUAN_TELEMETRY_TEST_UPSTREAM='<干净的 v3.8.12 源码目录>' node --test scripts/apply-telemetry.test.cjs
# 应用补丁后，在上游 kernel 目录执行：
go test -tags 'fts5 sqlcipher' ./api -run '^TestAnonymousTelemetrySetting$'
go run ./apicontract/cmd/apigen -check -root ..
```

协议参考：[TelemetryDeck Ingest API v2](https://docs.telemetrydeck.com/ingest/v2/)。

验证基准为上游 v3.8.12（`c901a60323f3ad22867145f16ace0cface627b5a`），叠加本仓库现有解锁和轻羽云补丁。匿名模块竞态测试、真实上游补丁应用测试、设置接口与同步结果定向回归、780 个 API 契约的生成产物校验、设置页 TypeScript 语法检查、脚本 ShellCheck 和四个平台的工作流结构检查均已通过。

额外检查发现两项既有问题：完整配置字段对账中的 `SystemSync.qingyuBinding` 缺少契约声明；桌面工作流原有 Windows 命令触发 ShellCheck 提示。本次未修改这两处。

2026-12-01 已完成 macOS arm64 本地打包和 App 实际启动验证，使用独立配置与工作区。启动和本机 S3 测试服务同步产生的事件，均由真实 TelemetryDeck HTTPS 接收端返回 HTTP 200；旧测试包使用 `isTestMode: true`，用户已确认可在后台收到测试事件。已核对匿名 ID 一致、重复同步去重和底层配置持久化。该包已删除关于页的统计开关与说明，实际界面和默认启用状态均已确认。包已做 ad-hoc 签名，产物及验证记录在 `artifacts/macos-telemetry-test/`，通过 `Launch-Test.command` 隔离启动。本次 Release 注入配置调整没有重新打包旧二进制，未验证真实轻羽云账号同步，尚未执行 Release 发布。本地测试签名下的 Quick Look 字体辅助进程错误未在本任务处理。
