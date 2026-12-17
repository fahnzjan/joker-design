"use client";

import Image from "next/image";
import { Expand, Pause, Play } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { cover } from "./gallery";
import { drawCloak, createHorizon } from "./cloak";

// Coordinates follow the original panorama. CSS applies the same crop to both layers.
const width = 2243;
const height = 701;
const turn = Math.PI * 2;
const preference = "mira-wallpaper-paused";

function glow(ctx: CanvasRenderingContext2D, x: number, y: number, radius: number, color: string) {
  const light = ctx.createRadialGradient(x, y, 0, x, y, radius);
  light.addColorStop(0, color);
  light.addColorStop(1, color.slice(0, 7) + "00");
  ctx.fillStyle = light;
  ctx.fillRect(x - radius, y - radius, radius * 2, radius * 2);
}

// Build a tile of wispy clouds once. Each depth layer moves at its own speed.
function mist() {
  const tile = document.createElement("canvas");
  tile.width = 640;
  tile.height = 112;
  const ctx = tile.getContext("2d")!;
  const pixels = ctx.createImageData(tile.width, tile.height);
  const noise = new Float32Array(tile.width * tile.height);
  for (let step = 64; step >= 2; step /= 2) {
    const cols = tile.width / step;
    const values = Float32Array.from(
      { length: cols * (Math.ceil(tile.height / step) + 1) },
      () => Math.random() - 0.5,
    );
    for (let y = 0; y < tile.height; y++) {
      const row = Math.floor(y / step) * cols;
      const dy = (y % step) / step;
      for (let x = 0; x < tile.width; x++) {
        const left = Math.floor(x / step);
        const right = (left + 1) % cols;
        const dx = (x % step) / step;
        const a = values[row + left] * (1 - dx) + values[row + right] * dx;
        const b = values[row + cols + left] * (1 - dx) + values[row + cols + right] * dx;
        noise[y * tile.width + x] += (a * (1 - dy) + b * dy) * Math.sqrt(step);
      }
    }
  }
  for (let i = 0; i < noise.length; i++) {
    const fade = Math.sin((Math.PI * Math.floor(i / tile.width)) / tile.height);
    pixels.data[i * 4] = 255;
    pixels.data[i * 4 + 1] = 137;
    pixels.data[i * 4 + 2] = 73;
    pixels.data[i * 4 + 3] = Math.max(0, noise[i] + 1.4) * fade * fade * 11;
  }
  ctx.putImageData(pixels, 0, 0);
  return tile;
}

function drawSky(ctx: CanvasRenderingContext2D, tile: HTMLCanvasElement, t: number) {
  ctx.globalAlpha = 0.31 + 0.14 * Math.sin(t * 0.83) + 0.06 * Math.sin(t * 1.37);
  glow(ctx, 1776, 296, 310, "#ffcf7aab");
  ctx.globalCompositeOperation = "source-over";
  for (const [top, depth, speed, opacity] of [
    [-85, 360, 10, 0.64],
    [154, 170, 19, 0.88],
    [335, 190, 27, 0.66],
  ]) {
    ctx.globalAlpha = opacity;
    const start = ((t * speed + top + width) % width) - width;
    ctx.drawImage(tile, start, top, width + 1, depth);
    ctx.drawImage(tile, start + width, top, width + 1, depth);
  }
  // The flock glides between short bouts of flapping, banking in the same wind.
  ctx.fillStyle = "#301519";
  const offsets = [
    [0, 0, 1],
    [32, -15, 0.78],
    [48, 12, 0.88],
    [81, -24, 0.64],
    [97, 5, 0.72],
    [134, -9, 0.52],
  ];
  offsets.forEach(([dx, dy, scale], index) => {
    const phase = (t / 32 + 0.3) % 1;
    const x = 2110 - phase * 905 + dx + 5 * Math.cos(t * 0.7 + index);
    const y = 191 + dy + 57 * Math.sin(phase * turn - 1) + 6 * Math.cos(t * 0.53 + index);
    const flap = Math.max(0, Math.sin(t * 1.48 + index * 0.75));
    const tip = -3.8 + flap * Math.sin(t * 13 + index) * 6;
    ctx.globalAlpha = Math.min(1, phase * 7, (1 - phase) * 5) * scale * 0.94;
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(-0.2 + 0.25 * Math.sin(t * 0.5 + index * 0.6));
    ctx.scale(scale, scale);
    ctx.beginPath();
    ctx.moveTo(-11, tip);
    ctx.quadraticCurveTo(-4, -4, 0, -0.7);
    ctx.quadraticCurveTo(4, -4, 11, tip);
    ctx.quadraticCurveTo(5, tip * 0.55, 0, 2.2);
    ctx.quadraticCurveTo(-5, tip * 0.55, -11, tip);
    ctx.fill();
    ctx.restore();
  });
  ctx.globalAlpha = 1;
}

function createScene(ctx: CanvasRenderingContext2D) {
  const clouds = mist();
  const drawHorizon = createHorizon();
  // Reuse one ember sprite instead of creating a gradient per particle each frame.
  const ember = document.createElement("canvas");
  ember.width = ember.height = 32;
  const paint = ember.getContext("2d")!;
  glow(paint, 16, 16, 16, "#ff571c6b");
  paint.fillStyle = "#ffc065";
  paint.beginPath();
  paint.ellipse(16, 16, 2.25, 4, 0.42, 0, turn);
  paint.fill();
  const sparks = Array.from({ length: 108 }, (_, i) => ({
    x: i % 2 ? Math.random() * 600 - 60 : 1580 + Math.random() * 630,
    y: 400 + Math.random() * 230,
    size: 0.75 + Math.random() ** 3 * 2.5,
    phase: Math.random(),
    life: 5 + Math.random() * 7,
  }));
  return (t: number) => {
    ctx.clearRect(0, 0, width, height);
    drawHorizon(ctx);
    drawCloak(ctx, t);
    drawSky(ctx, clouds, t);
    ctx.globalCompositeOperation = "lighter";
    for (const spark of sparks) {
      const age = (spark.phase + t / spark.life) % 1;
      const sway = t * 1.6 + spark.phase * turn;
      const x = spark.x + age * (85 + spark.size * 32) + Math.sin(sway) * 10;
      const y = spark.y - age * (220 + spark.size * 55) + Math.cos(sway) * 5;
      ctx.globalAlpha = Math.sin(age * Math.PI) ** 2 * (0.66 + 0.29 * Math.cos(sway * 2));
      const r = spark.size * 4;
      ctx.drawImage(ember, x - r, y - r, r * 2, r * 2);
    }
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = "source-over";
  };
}

export function Wallpaper({ open }: { open: () => void }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [paused, setPaused] = useState(true);
  const elapsed = useRef(0);

  useEffect(() => {
    const media = window.matchMedia("(prefers-reduced-motion: reduce)");
    function sync() {
      let manual = false;
      try {
        manual = localStorage.getItem(preference) === "true";
      } catch {
        /* Storage is optional. */
      }
      setPaused(media.matches || manual);
    }
    sync();
    media.addEventListener("change", sync);
    return () => media.removeEventListener("change", sync);
  }, []);

  const scene = useRef<ReturnType<typeof createScene> | null>(null);
  useEffect(() => {
    const layer = canvas.current;
    const ctx = layer?.getContext("2d");
    if (!layer || !ctx || paused) return;
    const render = (scene.current ??= createScene(ctx));
    let frame = 0,
      last = 0,
      visible = false;
    function tick(time: number) {
      frame = requestAnimationFrame(tick);
      if (time - last < 1000 / 30 - 1) return;
      if (last) elapsed.current += Math.min(time - last, 100) / 1000;
      last = time;
      render(elapsed.current);
    }
    function update() {
      cancelAnimationFrame(frame);
      last = 0;
      if (visible && !document.hidden) frame = requestAnimationFrame(tick);
    }
    const observer = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      update();
    });
    observer.observe(layer);
    document.addEventListener("visibilitychange", update);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      document.removeEventListener("visibilitychange", update);
    };
  }, [paused]);

  const label = paused ? "播放动态壁纸" : "暂停动态壁纸";
  return (
    <>
      <div className="panorama">
        <Image src={cover.src} fill unoptimized preload alt="落日下，旅人在悬崖上眺望远方" />
        <canvas ref={canvas} width={width} height={height} aria-hidden="true" />
      </div>
      <div className="cover-tools">
        <button
          title={label}
          aria-label={label}
          onClick={() => {
            setPaused(!paused);
            try {
              localStorage.setItem(preference, String(!paused));
            } catch {
              /* Apply for this visit. */
            }
          }}
        >
          {paused ? <Play size={15} /> : <Pause size={15} />}
        </button>
        <button
          className="view-cover"
          title="查看背景作品"
          aria-label="查看背景作品"
          onClick={open}
        >
          <Expand size={16} />
        </button>
      </div>
    </>
  );
}
