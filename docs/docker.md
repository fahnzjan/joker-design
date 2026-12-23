# Docker 部署与后台生成

## 在本机继续使用原有数据

本机已有 PostgreSQL、账号或作品时，保留原来的数据库与 `backend/data/`。开发模式只把 Redis 放进 Docker。以下命令在项目根目录执行。若使用 Colima 且默认 Docker 上下文不可用，先启动 `colima start`，并在运行 Docker 的终端执行 `export DOCKER_CONTEXT=colima`。

1. 启动队列存储，运行 `docker compose -f docker/redis.local.yaml up -d`。端口只绑定在本机 `127.0.0.1:26379`。
2. 在已有的 `backend/config.local.json` 顶层添加 `"redis_addr": "127.0.0.1:26379"`，保留数据库、七牛等其他字段。环境变量 `MIRA_REDIS_ADDR` 可覆盖配置。
3. 确认 PostgreSQL 运行后，在两个终端分别运行 `vp run backend` 和 `vp run worker`。前端沿用 `vp run dev`，管理端沿用 `vp run admin`。

Worker 退出时，API 仍会把请求写入数据库。重新启动 Worker 后它会继续处理。若要回到直接调用模式，先等已有任务结束，然后清空 `redis_addr` 并重启 API。

## 全套容器部署

[compose.yaml](../compose.yaml) 启动创作端、管理端、Go API、独立 Worker、PostgreSQL 17 和 Redis 7。默认使用独立的数据库和媒体卷。**已有账号、令牌、作品及任务不会自动迁入。** 不要将两个不同的数据库指向同一组工作目录或 Redis 队列。

首次在空环境部署，安装 Docker 和 Compose v2。准备 `backend/config.local.json` 和项目根目录的 `.env`。以下示例会保留已有文件。

```sh
umask 077
test -f backend/config.local.json || cp backend/config.example.json backend/config.local.json
test -f .env || printf 'POSTGRES_PASSWORD=%s\n' "$(openssl rand -hex 24)" > .env
```

- 已有 `.env` 时确认包含 `POSTGRES_PASSWORD`，使用随机十六进制字符串。数据库首次初始化后需保留该密码。若访问默认 Go 依赖代理超时，可将 `GOPROXY=https://goproxy.cn,direct` 写入 `.env`。
- 七牛私有空间等按[后端配置说明](backend.md#七牛云-kodo-媒体同步)填写。Compose 会覆盖数据库、Redis 地址和 API 监听地址。后端配置只读挂载，容器在启动时将其复制到内存文件系统，再以无特权用户运行。修改后运行 `docker compose up -d --force-recreate api worker`。
- 仅创作端与管理端映射到本机。若 3000 和 3001 被占用，可在 `.env` 分别设置 `WEB_PORT=13000` 和 `ADMIN_PORT=13001`。公网部署另需 HTTPS 反向代理与访问限流。

```sh
docker compose up -d --build --wait
docker compose ps
docker compose logs --tail 30 worker api
```

分别打开 [创作端](http://localhost:3000) 和 [管理端](http://localhost:3001)，使用自定义端口时替换链接端口。全新数据库可在私密终端执行 `docker compose exec api cat /srv/data/setup-code.txt` 获取一次性初始化码。不要把该码发给其他人。

停止使用 `docker compose down`，保留数据卷。备份时暂停写入，并同时保存 PostgreSQL、媒体卷、配置及密码。七牛只同步图片与视频，视频任务的 `job.json` 仍在媒体卷。要迁移已有服务，应先停写并备份，用 PostgreSQL 逻辑备份恢复到空库，同时恢复同一时间点的 `backend/data/` 至媒体卷并确保容器内 UID 10001 可读写。核验后再切换访问入口。

容器包含 FFmpeg、FFprobe 和中英文字体。离线语音识别所需的 Whisper 可执行文件与模型需另外提供。仅接受 URL 的重拍通道需要公开的 HTTPS 地址，设置 `video_reference_base` 后，将该地址下的 `/video-references/{token}/clip.mp4` 路径单独反代到管理端 Caddy，禁用缓存和链接日志。

## 任务如何恢复

- 通过参数校验的请求先写入 PostgreSQL 的 `mira_generation_jobs`，API 返回 HTTP 202 和当前用户的任务编号。Redis 只传任务编号。请求体可能包含提示词和参考素材，提交处理结束后清空。通道密钥由 Worker 从数据库读取。
- 每个 Worker 的 Asynq 图片队列、视频队列各有 8 个并行处理名额。提交、查询和下载各占用执行时间，上游实际同时出图或出视频的数量还取决于通道。多开 Worker 会增加总并发。
- Worker 每秒检查到期任务。正常查询间隔约 4 秒。Redis 发生数据丢失时，未消费的投递约 30 秒后可重新投递。进程异常退出时，处理中任务的数据库锁定时间为 12 分钟。已拿到上游编号的任务恢复查询。若付费请求已开始但没有可靠回执，系统会提示核对商家记录，避免自动重发。
- 只有已经入库的任务能在关页后继续。图片完成后写入「作品」，在线时还会显示在原画布节点。视频保存在「已有视频」，画布重新打开后可查询最新状态。停止浏览器等待不会撤销已受理请求。
- 默认最长跟踪 24 小时，队列终态回执保留 30 天。后台的 2,000 条图片生成记录上限单独计算，未结束的队列任务暂不清理。删除队列回执不会删除作品或视频。
- 如需查看积压，可运行下方只读统计命令。不要手动把已发出的任务改回 `queued`。

```sh
docker compose exec postgres psql -U mira -d mira -c \
  "SELECT kind, phase, count(*) FROM mira_generation_jobs GROUP BY kind, phase"
```

## 集成测试

临时 Redis 实例应与业务队列完全隔离。测试会启动独立 PostgreSQL 测试库并使用模拟上游，不调用付费生成接口。

```sh
docker run --rm -d --name joker-design-test-redis -p 127.0.0.1:26380:6379 redis:7-alpine
(cd backend && MIRA_TEST_REDIS_ADDR=127.0.0.1:26380 go test -race ./...)
docker stop joker-design-test-redis
```
