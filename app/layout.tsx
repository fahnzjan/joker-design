import type { Metadata } from "next";
import "./globals.css";
import { StudioShell } from "./studio-shell";

export const metadata: Metadata = {
  title: "小丑创作",
  description: "用文字和参考图创作图像，发现和收藏喜欢的视觉风格。",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="zh-CN">
      <body>
        <StudioShell>{children}</StudioShell>
      </body>
    </html>
  );
}
