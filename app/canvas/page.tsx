"use client";

import { Canvas } from "../canvas";
import { Composer } from "../composer";
import { useStudio } from "../studio-shell";
import "../canvas.css";

export default function CanvasPage() {
  const { ready, composer, canvas, activeBoardId, login } = useStudio();
  if (!ready) return <output className="empty">正在加载画布…</output>;
  if (!composer.loggedIn) {
    return (
      <div className="empty">
        <button onClick={login}>登录后使用画布</button>
      </div>
    );
  }
  return (
    <Canvas key={activeBoardId} {...canvas}>
      <Composer key={canvas.board.active} {...composer} />
    </Canvas>
  );
}
