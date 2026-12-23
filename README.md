## 小丑创作

[工程架构](docs/architecture.md) · [后端配置](docs/backend.md) · [画布](docs/canvas.md) · [视频创作](docs/video.md)

图片和视频支持独立 Worker 后台生成。请参阅 [Docker 部署与后台生成](docs/docker.md)，可选本机开发模式或全套容器部署。启用队列后需同时运行 API 和 Worker。

在线生图需要 Go 服务和 PostgreSQL。首次使用请先[配置数据库或导入旧版 JSON](docs/backend.md#postgresql)。前端、管理后台与 Go 服务分别启动。

- **Go 后端**：在项目根目录运行 `pnpm backend`（监听 `127.0.0.1:8787`）
- **创作前端**：在项目根目录运行 `pnpm dev`（默认 [http://localhost:3000](http://localhost:3000)）
- **管理后台（独立项目 `admin/`）**：在项目根目录运行 `pnpm admin`，或进入 `admin` 目录运行 `pnpm install && pnpm dev`（默认 [http://localhost:3001](http://localhost:3001)）

使用全新数据库时，首次打开管理后台 [http://localhost:3001](http://localhost:3001)，用 `backend/data/setup-code.txt` 中的一次性初始化码创建管理员。按[后台配置说明](docs/backend.md)管理用户、令牌与模型。用户可在首页或画布注册和登录，注册后自动加入后台用户列表。游客可使用本地预览。

This is a [Next.js](https://nextjs.org) project bootstrapped with [`create-next-app`](https://nextjs.org/docs/app/api-reference/cli/create-next-app).

## Getting Started

First, run the development server:

```bash
npm run dev
# or
yarn dev
# or
pnpm dev
# or
bun dev
```

Open [http://localhost:3000](http://localhost:3000) with your browser to see the result.

You can start editing the page by modifying `app/page.tsx`. The page auto-updates as you edit the file.

This project uses [`next/font`](https://nextjs.org/docs/app/building-your-application/optimizing/fonts) to automatically optimize and load [Geist](https://vercel.com/font), a new font family for Vercel.

## Learn More

To learn more about Next.js, take a look at the following resources:

- [Next.js Documentation](https://nextjs.org/docs) - learn about Next.js features and API.
- [Learn Next.js](https://nextjs.org/learn) - an interactive Next.js tutorial.

You can check out [the Next.js GitHub repository](https://github.com/vercel/next.js) - your feedback and contributions are welcome!

## Deploy on Vercel

The easiest way to deploy your Next.js app is to use the [Vercel Platform](https://vercel.com/new?utm_medium=default-template&filter=next.js&utm_source=create-next-app&utm_campaign=create-next-app-readme) from the creators of Next.js.

Check out our [Next.js deployment documentation](https://nextjs.org/docs/app/building-your-application/deploying) for more details.
