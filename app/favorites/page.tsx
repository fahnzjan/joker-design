import { Gallery } from "../collection";

export const metadata = { title: "我的收藏 · 小丑创作" };

export default function Page() {
  return <Gallery view="favorites" />;
}
