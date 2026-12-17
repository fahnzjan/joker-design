import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Mira AI · 管理后台",
  description: "管理 Mira 图片服务的令牌、开放模型与用户账号。",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="zh-CN">
      <body>{children}</body>
    </html>
  );
}
