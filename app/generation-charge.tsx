import { useEffect, useRef, useState } from "react";
import { animateCharge } from "./charge-wave";

// Keep the submitted reference through the last fill, even when the first
// result of a batch changes the selected version. Cancellation skips the fill.
export function useChargeFinish(active: boolean, result?: string, preview?: string) {
  const [start, setStart] = useState<{ result?: string; preview?: string }>();
  if (active && !start) setStart({ result, preview });
  const finishing = !active && start && result && result !== start.result ? start : undefined;
  if (!active && start && !finishing) setStart(undefined);
  useEffect(() => {
    if (!finishing) return;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const timer = setTimeout(() => setStart(undefined), reduced ? 0 : 480);
    return () => clearTimeout(timer);
  }, [finishing]);
  return finishing;
}

type Props = {
  label: string;
  progress?: number;
  estimatedProgress?: number;
  finishing?: boolean;
};

export function GenerationCharge({ label, progress, estimatedProgress, finishing }: Props) {
  const confirmed = finishing
    ? 100
    : typeof progress === "number" && Number.isFinite(progress)
      ? Math.min(99, Math.max(0, progress))
      : undefined;
  const level =
    typeof estimatedProgress === "number" && Number.isFinite(estimatedProgress)
      ? Math.max(confirmed ?? 0, Math.min(99, estimatedProgress))
      : (confirmed ?? 0);
  const estimating = level > (confirmed ?? 0);
  const canvas = useRef<HTMLCanvasElement>(null);
  const fill = useRef(level);
  useEffect(() => {
    fill.current = level;
  }, [level]);
  useEffect(() => {
    if (canvas.current) return animateCharge(canvas.current, () => fill.current, estimating);
  }, [estimating]);
  return (
    <div
      className="generation-charge"
      data-estimating={estimating || undefined}
      data-charged={finishing || undefined}
    >
      <progress aria-label={label} value={confirmed} max={100} />
      <div className="charge-level" style={{ transform: `translateY(${100 - level}%)` }}>
        <canvas ref={canvas} className="charge-wave" aria-hidden="true" />
        <div className="charge-surface" />
      </div>
    </div>
  );
}
