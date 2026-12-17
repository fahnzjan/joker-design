// Local coordinates in the 2243 × 701 dusk panorama. Only the sky behind
// the original train needs to be painted when the wind lifts the fabric.
export function createHorizon() {
  const patch = document.createElement("canvas");
  patch.width = 116;
  patch.height = 72;
  const ctx = patch.getContext("2d")!;
  ctx.translate(-1784, -363);
  const sky = new Path2D(
    "M1786 369 Q1813 392 1844 387 Q1859 386 1876 396 L1871 401 Q1890 408 1886 413 L1872 414 L1879 423 L1861 420 L1868 429 L1844 429 L1836 431 L1819 429 L1810 430 L1792 424 L1786 418 Z",
  );
  ctx.clip(sky);
  ctx.fillStyle = "#fe6521";
  ctx.fillRect(1784, 363, 116, 72);
  const light = ctx.createLinearGradient(1800, 370, 1810, 431);
  light.addColorStop(0, "#ff8940");
  light.addColorStop(0.4, "#fc7a37");
  light.addColorStop(1, "#ff752b");
  ctx.fillStyle = light;
  ctx.beginPath();
  ctx.ellipse(1776, 313, 136, 124, 0, 0, Math.PI * 2);
  ctx.fill();
  return (target: CanvasRenderingContext2D) => target.drawImage(patch, 1784, 363);
}

// Each fold is a chain of equal-length segments. Wind changes their direction,
// so the cloth lifts and unfurls without stretching or moving the shoulders.
// Rows run from the lit top edge to the shaded lining. Staggered lengths
// leave narrow, torn pennants along the free edge.
const folds = [
  // Across, length, shadow, rim
  [0, 92, "#670504", "#ec3713"],
  [0.05, 80, "#560203", "#c61508"],
  [0.13, 102, "#710504", "#f21d09"],
  [0.2, 86, "#450104", "#b60703"],
  [0.26, 91, "#390204", "#810203"],
  [0.34, 112, "#570302", "#cc0b04"],
  [0.39, 97, "#430103", "#780205"],
  [0.49, 106, "#260102", "#510103"],
  [0.57, 90, "#3b0204", "#8a0503"],
  [0.68, 100, "#330104", "#530203"],
  [0.75, 89, "#220103", "#440102"],
  [0.79, 93, "#400305", "#760405"],
  [0.87, 76, "#260204", "#470102"],
  [0.93, 82, "#310203", "#790603"],
  [1, 70, "#1e0203", "#450203"],
] as const;

export function drawCloak(ctx: CanvasRenderingContext2D, time: number) {
  ctx.save();
  ctx.translate(1784, 366);
  // The collar and the tucked edge stay against the traveler's back.
  ctx.fillStyle = "#270406";
  ctx.fill(new Path2D("M-11 8 Q-13 0 -3 -1 L0 0 Q6 10 13 22 Q5 40 4 50 L2 52 L-2 47 Z"));
  const gust = 0.52 + 0.28 * Math.sin(time * 1.73) + 0.2 * Math.sin(time * 2.61 + 1);
  const phase = time * 6.6 + 0.65 * Math.sin(time * 1.9);
  let previous: number[] = [];
  for (const [v, length, shadow, rim] of folds) {
    let x = -11 * v;
    let y = 7 * v;
    const row = [x, y];
    for (let s = 2; s < length; s += 4) {
      const free = Math.min(1, s / 86);
      const drape = (0.96 + 0.62 * v) * Math.exp(-s / (31 + 11 * v)) + 0.09 * v;
      const wave = Math.sin(s * 0.093 - phase - v * 1.35);
      const flutter = Math.sin(s * 0.17 - 1.63 * phase + v * 5);
      const pitch = drape + free * (0.52 * wave + 0.19 * free * flutter - 0.04 - gust * 0.48);
      x += 4 * Math.cos(pitch);
      y += 4 * Math.sin(pitch);
      row.push(x, y);
    }
    if (previous.length) {
      const shade = ctx.createLinearGradient(0, 0, x, y);
      shade.addColorStop(0, shadow);
      shade.addColorStop(0.42 + 0.12 * Math.sin(phase + v * 4), shadow);
      shade.addColorStop(1, rim);
      ctx.fillStyle = ctx.strokeStyle = shade;
      ctx.lineWidth = 0.85;
      ctx.lineJoin = "round";
      ctx.beginPath();
      for (let i = 0; i < previous.length; i += 2) ctx.lineTo(previous[i], previous[i + 1]);
      for (let i = row.length - 2; i >= 0; i -= 2) ctx.lineTo(row[i], row[i + 1]);
      ctx.closePath();
      ctx.stroke();
      ctx.fill();
    }
    previous = row;
  }
  ctx.restore();
}
