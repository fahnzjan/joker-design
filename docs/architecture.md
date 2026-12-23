# 小丑创作工程架构

项目在同一个仓库维护两个 Web 应用和一个 Go 后端。Go 后端共用一套代码和一个可执行文件，分别以 HTTP API 和后台 Worker 两种方式运行。API 负责接收请求和展示结果，Worker 负责向上游提交生成任务、查询进度和保存成品。

下图展示启用队列与七牛云后的主流程。开发环境和 Docker 环境的进程关系相同，数据库和文件目录各自独立。

## 1. 系统总览

```mermaid
flowchart TB
    User["创作者"] --> Web["Next.js 创作端 · 3000"]
    Staff["管理员"] --> Admin["Vue 管理端 · 3001"]
    Web <-->|草稿与待同步修改| Local[("浏览器 IndexedDB")]
    Web -->|Next.js 同源代理| API["Go HTTP API · 8787"]
    Admin -->|开发用 Vite，容器用 Caddy| API
    API <-->|账号、工作区、任务与记录| PG[("PostgreSQL 17")]
    Worker["Go Worker · Asynq"] <-->|取到期任务、更新状态| PG
    Worker <-->|投递与消费任务编号| Redis[("Redis 7")]
    Worker -->|生成、查询、下载| Provider["SubRouter 模型通道"]
    API -->|模型发现与通道配置查询| Provider
    API <-->|读取、编辑、导出| Files[("共享媒体目录")]
    Worker -->|归档图片、视频和回执| Files
    API <-->|异步上传、缺失时取回| Kodo[("七牛云 Kodo 私有空间")]
```

**三个设计决定影响排障和部署。**

- PostgreSQL 保存任务状态和待发送的请求。Worker 从数据库选取到期任务，通过 Redis 分发编号，再按编号读取执行所需的数据。API 接单时无需同步等待 Redis 或上游。
- API 和 Worker 必须连接同一个业务库、读写同一个媒体目录。七牛同步由 API 进程运行，Worker 保存完成与七牛上传完成是两个时间点。
- 生成、媒体编辑、时间轴导出有各自的执行方式和并发上限。排查速度时先确认用户正在执行哪一种操作。

## 2. 仓库与模块

| 位置                          | 职责                                                                               | 建议从这里开始看                                                                                                                    |
| ----------------------------- | ---------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `app/`                        | Next.js 16 App Router、React 19、TypeScript。首页、灵感、画布、作品、收藏          | [根布局](../app/layout.tsx)、[工作室状态与操作](../app/studio-shell.tsx)                                                            |
| `app/api/mira/`               | 校验允许代理的路径、转发会话与媒体请求；Go 完成原图鉴权后，用 Sharp 生成预览       | [同源代理](../app/api/mira/%5B...path%5D/route.ts)、[预览](../app/api/mira/image-preview.ts)                                        |
| `app/video/`                  | 视频提交与进度、逐帧编辑、字幕、时间轴                                             | [任务管理](../app/video/use-video-jobs.ts)、[帧编辑器](../app/video/frame-editor.tsx)、[时间轴模型](../app/video/timeline-model.ts) |
| `admin/`                      | Vue 3、Vite、Pinia、Vue Router、Element Plus。管理用户、令牌、模型、预设和生成记录 | [业务页面](../admin/src/views/mira/)、[接口封装](../admin/src/api/mira/index.ts)                                                    |
| `backend/`                    | Go HTTP 服务、Worker、模型适配、媒体处理和七牛同步                                 | [启动与路由](../backend/main.go)、[任务调度](../backend/jobs.go)                                                                    |
| `backend/internal/database/`  | pgx 连接池、嵌入式 SQL 迁移和启动锁                                                | [数据库入口](../backend/internal/database/database.go)、[迁移目录](../backend/internal/database/migrations/)                        |
| `public/`                     | 前端静态资源和内置示例作品                                                         | [作品定义](../app/gallery.ts)                                                                                                       |
| `tests/`、`backend/*_test.go` | 前端逻辑测试、Go 接口及数据库测试、模拟上游、并发与恢复测试                        | [前端测试](../tests/)、[队列集成测试](../backend/jobs_test.go)                                                                      |
| `docker/`、仓库根目录         | 镜像构建、反向代理、服务编排、本地开发命令                                         | [Dockerfile](../Dockerfile)、[Compose](../compose.yaml)、[脚本](../package.json)                                                    |

### 模型从哪里来

管理员在管理端配置通道令牌，Go 查询上游模型清单和商家参数，管理员核对并开放允许的模型与参数组合。创作端通过 `/models` 和 `/video-models` 获取可选项。Go 校验用户选择，按通道协议组装上游 JSON 或 multipart 请求。Worker 提交前再次检查账号和通道，密钥由服务端读取。

相关实现见 [模型发现](../backend/discovery.go)、[在售线路](../backend/inventory.go)、[协议识别](../backend/protocol_discovery.go)、[图片能力](../backend/capabilities.go) 和 [视频协议](../backend/video.go)。默认上游为 SubRouter。图片上游地址可配置，当前视频通道选择依赖 SubRouter 地址。

## 3. 从点击生成到保存结果

```mermaid
sequenceDiagram
    participant UI as 创作端
    participant API as Go API
    participant DB as PostgreSQL
    participant W as Worker
    participant R as Redis
    participant S as 上游模型服务
    participant F as 共享媒体目录
    UI->>API: 提交图片、视频或重拍请求
    API->>API: 校验会话、通道、参数与素材
    opt 视频任务
        API->>F: 初始化 job.json 和提交快照
    end
    API->>DB: 写入任务，图片同时写入生成记录
    API-->>UI: HTTP 202 和本地任务编号
    W->>DB: 选取到期任务
    W->>R: 发送任务编号到对应队列
    R-->>W: 消费任务编号
    W->>DB: 领取任务，提交前持久化 sending
    W->>S: 首次提交付费请求
    S-->>W: 返回结果或上游任务编号
    opt 上游异步处理
        W->>DB: 更新为 polling，设置下次查询时间
        loop 后续调度
            W->>S: 使用原编号查询
            S-->>W: 进度或结果
        end
    end
    W->>F: 保存图片或视频、封面及视频回执
    W->>DB: 更新任务终态，图片同步写入作品库
    opt 页面仍在等待
        UI->>API: 用本地编号查询
        API-->>UI: 返回当前用户的状态和结果
    end
```

| 流程        | 图片                                                                             | 视频                                                                                       |
| ----------- | -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| 画布入口    | [图片批次调度](../app/image-jobs.ts)、[生成与轮询](../app/studio.ts)             | [提交与占位节点](../app/video/use-video-jobs.ts)、[跨画布轮询](../app/video/video-jobs.ts) |
| Go 提交接口 | `POST /images/generations`、`POST /images/edits`                                 | `POST /videos`、`POST /videos/{id}/reshoot`                                                |
| 查询接口    | `GET /tasks/mira_{id}`，按用户和编号查库                                         | `GET /videos/{id}`，队列任务读取本地回执                                                   |
| Worker      | [job_image.go](../backend/job_image.go)                                          | [job_video.go](../backend/job_video.go)                                                    |
| 完成后      | 保存归档图和工作区图片，按任务编号写入「作品」。页面仍在等待时，前端追加到原节点 | 下载并校验视频、更新任务目录。可在「已有视频」查看，重新打开含任务编号的画布可继续读取状态 |

表中为 Go 路径。浏览器请求加 `/api/mira` 前缀。前端使用 HTTP 轮询。页面关闭后，已写入数据库的任务继续执行；仍在浏览器排队、尚未发出的请求无法由 Worker 接管。

### 并发和恢复

| 环节         | 当前实现                                                                                                                |
| ------------ | ----------------------------------------------------------------------------------------------------------------------- |
| 浏览器       | 图片最多同时运行 8 个单图请求，视频最多跟踪 8 个并行任务，支持多个画布节点                                              |
| Go API       | 每个进程的图片、视频提交各有 8 个名额，视频查询另有 8 个名额。提交过载时可返回 429                                      |
| Worker       | 每个进程分别消费 `mira_image` 和 `mira_video` 两个队列，各 8 路。每次提交或查询占用一个执行名额，等待下次查询时释放名额 |
| 上游         | 实际生成速度和同时运行的任务数由模型通道决定。增加 Worker 会增加本系统的并发，不会提高商家配额                          |
| 本地媒体处理 | API 的重型视频操作使用独立的 2 个名额。时间轴导出另限每个 API 进程同时 2 个、每位用户 1 个                              |

业务任务阶段为 `queued → sending → polling → done`，同步返回成品时可以跳过 `polling`，失败进入 `failed`。视频回执还可能标记为 `unknown`，提示核对商家记录。

- Worker 每秒扫描到期任务，正常查询间隔约 4 秒。未消费的投递约 30 秒后可再次分发，已领取的任务有 12 分钟处理期限。
- 发送付费请求前先持久化 `sending`。异常中断后，能找到原回执就继续查询或保存。若无法确认上游是否受理，保留失败或待核对状态，避免自动重发。
- 常规上游任务最长跟踪 24 小时。完成或失败的队列回执保留约 30 天。图片生成历史和用户作品各有独立的保存规则。
- 若未配置 `redis_addr` 或 `MIRA_REDIS_ADDR`，新任务走兼容的直接调用流程。已入队任务仍需要 Worker 处理。

## 4. 画布与工作区

```mermaid
flowchart LR
    UI["React 工作室"] --> Board["画布与节点操作"]
    Board --> Sync["工作区同步"]
    Sync <-->|缓存和待提交修改| Cache[("IndexedDB")]
    Sync -->|先上传图片| Asset["工作区素材接口"]
    Asset --> Files[("按用户和内容摘要存储")]
    Sync -->|带 revision 提交快照| API["工作区接口"]
    API <--> PG[("mira_workspaces")]
    API -->|版本冲突返回 409| Merge["读取新版本并合并"]
    Merge --> Sync
```

登录后的工作区以账号为单位，包含当前画布编号、画布列表、作品历史和收藏。节点保存草稿、引用关系、结果编号和当前输出，视频节点还可保存时间轴。大文件独立存放，快照保留素材路径或编号。

浏览器先在 IndexedDB 缓存修改，再把图片上传为工作区素材，最后提交带版本号的 JSON 快照。若另一台设备或 Worker 已更新版本，前端会重新读取、合并并重试。同一画布发生不同修改时可保留两个版本。图片 Worker 只更新作品历史，避免覆盖用户的新画布。

入口依次为 [节点模型](../app/workflow.ts)、[画布操作](../app/use-board.ts)、[本地缓存与素材上传](../app/workspace-storage.ts)、[同步](../app/workspace-sync.ts)、[冲突合并](../app/workspace.ts) 和 [服务端保存](../backend/workspace.go)。

## 5. 数据与文件归属

| 存储                                                      | 内容与保留规则                                                                                               |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| PostgreSQL · `mira_users`、`mira_sessions`                | 账号、角色、密码摘要、会话摘要与过期时间                                                                     |
| PostgreSQL · `mira_tokens`、`mira_models`、`mira_presets` | 服务通道、上游凭据、模型协议与提示词预设。限制数据库和备份访问权限                                           |
| PostgreSQL · `mira_workspaces`                            | 按用户保存工作区 JSONB 快照与版本                                                                            |
| PostgreSQL · `mira_generation_jobs`                       | 图片和视频共用的任务编号、归属、处理阶段、调度时间和结果。提交阶段结束后清空请求体                           |
| PostgreSQL · `mira_generations`                           | 图片生成记录、参数快照、用量、结果文件名。新增时保留最近 2,000 条，暂时跳过仍有活动任务的旧记录              |
| PostgreSQL · `mira_schema_migrations`、`mira_imports`     | 已执行的数据库迁移与旧数据导入标记                                                                           |
| Redis                                                     | Asynq 队列、执行状态和重试信息。业务消息只携带任务编号                                                       |
| 共享目录 · `assets/`                                      | 生成归档图与参考图。归档清理仅处理被淘汰记录所属的本地文件                                                   |
| 共享目录 · `workspaces/<用户 ID>/<SHA-256>`               | 工作区图片。作品图片独立于后台 2,000 条记录上限                                                              |
| 共享目录 · `videos/<用户指纹>/<任务 ID>/`                 | `job.json`、`submit.json`、`query.json`、`source.mp4`、封面、缩略图等                                        |
| 共享目录 · `video-references/`                            | 供特定通道重拍的限时片段。链接有效期 15 分钟                                                                 |
| 七牛云 Kodo                                               | 私有空间的 `joker-design/assets/`、`joker-design/workspaces/`、`joker-design/videos/` 保存符合规则的媒体副本 |

**后台的生成记录页合并了两个来源。** 图片来自数据库，视频由 [video_history.go](../backend/video_history.go) 扫描用户任务目录，并由 [generations.go](../backend/generations.go) 汇总。排查视频历史缺失时要检查共享目录、用户指纹和 `job.json`。

API 启动后执行一次媒体同步，之后每轮结束约一分钟再扫描。它会校验私有空间和文件内容，读取时可按需恢复缺失媒体。数据库、任务 JSON、临时导出和运行配置不在同步范围内。**备份和迁移要同时保存 PostgreSQL、完整媒体目录及配置。** 详见 [同步实现](../backend/media_sync.go) 和 [七牛适配](../backend/qiniu.go)。

## 6. 视频编辑与导出

生成后的处理由 Go 调用 FFmpeg 和 FFprobe。帧读取、截取、缩略图、波形和本地字幕识别走媒体接口。离线语音识别额外依赖 Whisper 程序与模型。重拍会创建新的生成任务。

时间轴导出由 [timeline_export.go](../backend/timeline_export.go) 在 API 进程内创建后台任务，[timeline_render.go](../backend/timeline_render.go) 负责渲染。导出最长运行 10 分钟，成功结果可下载约 30 分钟。导出状态保存在进程内存中，API 重启会丢失未完成任务和下载入口。导出用到的共享素材仍按原规则保存。

## 7. 访问边界与运行方式

创作端与管理端分别代理自己的同源接口。Go 负责校验登录身份、管理员权限和资源归属。普通会话使用 `mira_session`，管理会话使用 `mira_admin`，两者均使用 HttpOnly、SameSite Strict Cookie，有效期为 24 小时。管理端在开发环境使用 [Vite 代理](../admin/vite.config.ts)，容器环境使用 [Caddy](../docker/Caddyfile)。临时重拍链接按随机令牌和过期时间单独检查。

| 组件       | 本机开发                                                       | 完整 Compose                                       |
| ---------- | -------------------------------------------------------------- | -------------------------------------------------- |
| 创作端     | `vp run dev`，默认 3000                                        | `web`，Next.js standalone                          |
| 管理端     | `vp run admin`，默认 3001                                      | `admin`，Caddy 托管静态文件                        |
| HTTP API   | `vp run backend`，默认 127.0.0.1:8787                          | `api`，内网 8787                                   |
| 后台任务   | `vp run worker`                                                | `worker`，与 API 共用后端镜像，启动参数为 `worker` |
| PostgreSQL | 现有本机数据库                                                 | `postgres`，独立持久卷                             |
| Redis      | [开发 Redis 配置](../docker/redis.local.yaml)，127.0.0.1:26379 | `redis`，内网 6379，开启 AOF                       |
| 媒体目录   | `backend/data/`                                                | `media` 卷挂载到两个 Go 容器的 `/srv/data`         |

完整 Compose 默认只向本机发布两个 Web 端口。配置文件和数据库密码保留在 Git 忽略的本地文件中。首次运行完整 Compose 会使用独立的数据卷，已有本机账号和作品需要单独迁移。

## 8. 常见问题从哪里查

| 现象                             | 首先检查                                                                                                      |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| API 可访问，但任务一直等待       | 检查 Worker 进程、Redis 地址、任务表的 `phase`、`due_at` 和 `dispatch_at`。API 的 `/healthz` 只检查数据库连接 |
| 已有商家任务，但重启后看似没进度 | 核对原始回执、12 分钟处理期限及通道是否仍可查询。避免直接重发付费请求                                         |
| 图片在作品库可见，原节点没有结果 | 检查提交页面是否已离开，以及工作区版本合并情况。离线完成时 Worker 仅追加作品历史                              |
| 本地能看，云端暂时没有           | 检查 API 的同步日志、私有空间配置、文件类型和共享目录挂载                                                     |
| 生成并发设为 8，导出仍只有 2     | 检查 API 的导出限制。调整生成 Worker 数量不会改变导出名额                                                     |

进一步阅读 [Docker 部署与恢复](docker.md)、[后端与七牛配置](backend.md)、[画布交互](canvas.md)、[视频编辑](video.md)。
