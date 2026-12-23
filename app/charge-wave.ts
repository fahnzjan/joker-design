// The canvas travels with the fill. Only the crest moves above the measured level.
const surface = 28;
const beat = 0.78;

function paint(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  time: number,
  fill: number,
  estimated: boolean,
) {
  const span = Math.min(h - surface, Math.max(12, ((h - surface) * fill) / 100));
  const scale = Math.min(1.35, w / 220, (h - surface) / 140);
  const tick = Math.floor(time / beat);
  // Stagger the left, middle and right impacts without restarting on a poll.
  const center = (i: number) => w * (0.5 + 0.31 * Math.sin(i * 2.4));
  const age = time - tick * beat;
  const hit = center(tick);
  const lift = (1 - Math.exp(-age * 32)) * Math.exp(-age * 6);
  const width = Math.min(56, w * 0.16);
  const crest = (x: number) => {
    const d = Math.abs(x - hit) / width;
    const ripple = Math.exp(-((d - age * 5) ** 2) * 4);
    const swell = Math.sin(x * 0.048 + time * 4) + Math.sin(x * 0.092 - time * 3) * 0.6;
    return surface - scale * (swell + lift * (15 * Math.exp(-d * d) + 7 * ripple));
  };

  ctx.clearRect(0, 0, w, h);
  const wave = new Path2D();
  wave.moveTo(0, crest(0));
  for (let x = 3; x < w; x += 3) wave.lineTo(x, crest(x));
  wave.lineTo(w, crest(w));
  const glow = new Path2D(wave);
  glow.lineTo(w, h);
  glow.lineTo(0, h);
  const wash = ctx.createLinearGradient(0, surface - 10, 0, surface + 42);
  wash.addColorStop(0, "#87fff7a6");
  wash.addColorStop(0.38, "#1beee944");
  wash.addColorStop(1, "#15bdf200");
  ctx.fillStyle = wash;
  ctx.fill(glow);

  const flare = (x: number, y: number, rx: number, ry: number, opacity: number) => {
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(rx, ry);
    const light = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
    light.addColorStop(0, "#efffff");
    light.addColorStop(0.3, "#77ffec99");
    light.addColorStop(1, "#3effff00");
    ctx.globalAlpha = opacity;
    ctx.fillStyle = light;
    ctx.fillRect(-1, -1, 2, 2);
    ctx.restore();
  };

  // Each pulse accelerates up to its impact point, with a fan of smaller trails.
  for (let i = 1; i <= 2; i++) {
    const remaining = i * beat - age;
    const lead = center(tick + i);
    for (let j = -3; j <= 3; j++) {
      const t = remaining / (1.16 - Math.abs(j) * 0.095);
      if (t >= 1) continue;
      const x = lead + j * width * t * 0.5;
      const y = surface + span * t * (1.4 - t * 0.4);
      const length = Math.min(72, span * 0.54) / (1 + Math.abs(j) * 0.38);
      if (j === 0) flare(x, y + length * 0.25, width * 0.53, length * 0.6, (1 - t) * 0.82);
      const tail = ctx.createLinearGradient(x, y, x, y + length);
      tail.addColorStop(0, "#caffff");
      tail.addColorStop(0.26, "#47ffee88");
      tail.addColorStop(1, "#00cffa00");
      ctx.globalAlpha = (1 - t * t) * (j === 0 ? 1 : 0.65);
      ctx.strokeStyle = tail;
      ctx.lineWidth = j === 0 ? 2.4 : 1.2;
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x + j * width * 0.1, y + length);
      ctx.stroke();
    }
  }
  ctx.globalAlpha = 1;
  ctx.strokeStyle = "#40ffef55";
  ctx.lineWidth = 5;
  ctx.stroke(wave);
  ctx.setLineDash(estimated ? [7, 3] : []);
  ctx.strokeStyle = "#c3fff9";
  ctx.lineWidth = 1.6;
  ctx.stroke(wave);
  ctx.setLineDash([]);

  const y = crest(hit) + 6;
  flare(hit, y, width * (1 + age * 2), y, lift * 1.65);
}

export function animateCharge(canvas: HTMLCanvasElement, level: () => number, estimated: boolean) {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  let w = 0,
    h = 0,
    frame = 0,
    last = 0;
  const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
  const resize = new ResizeObserver(([entry]) => {
    ({ width: w, height: h } = entry.contentRect);
    if (!w || h <= surface) return;
    const ratio = Math.min(window.devicePixelRatio, 2, 1200 / w);
    canvas.width = Math.ceil(w * ratio);
    canvas.height = Math.ceil(h * ratio);
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  });
  resize.observe(canvas);
  const draw = (now: number) => {
    frame = requestAnimationFrame(draw);
    if (now - last < 30 || !w || h <= surface) return;
    last = now;
    paint(ctx, w, h, now / 1000, level(), estimated);
    if (!canvas.hasAttribute("data-active")) canvas.dataset.active = "";
  };
  let visible = false;
  function sync() {
    cancelAnimationFrame(frame);
    if (visible && !motion.matches) frame = requestAnimationFrame(draw);
    else delete canvas.dataset.active;
  }
  const observer = new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting;
    sync();
  });
  observer.observe(canvas);
  motion.addEventListener("change", sync);
  return () => {
    cancelAnimationFrame(frame);
    motion.removeEventListener("change", sync);
    observer.disconnect();
    resize.disconnect();
  };
}
