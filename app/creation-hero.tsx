import { NearbyImage } from "./nearby-image";
import { Activity, useEffect, useRef, useState, type ReactNode } from "react";
import {
  ArrowUpRight,
  ChevronLeft,
  ChevronRight,
  Film,
  Plus,
  Sparkles,
  Workflow,
} from "lucide-react";
import { artworks } from "./gallery";
import { Wallpaper } from "./wallpaper";
import type { Draft } from "./workflow";
import "./creation-hero.css";

const templates = [
  { id: "sakura", title: "东方人像", ratio: "3:4" },
  { id: "coast", title: "夏日插画", ratio: "16:9" },
  { id: "amber", title: "产品摄影", ratio: "4:3" },
].map(({ id, ...template }) => ({
  ...template,
  art: artworks.find((item) => item.id === id)!,
}));

type Props = {
  boardMode: boolean;
  setBoardMode: (enabled: boolean) => void;
  create: (draft?: Partial<Draft>, notice?: string) => void;
  children: ReactNode;
  composer: ReactNode;
  videoComposer: ReactNode;
};

export function CreationHero({
  boardMode,
  setBoardMode,
  create,
  children,
  composer,
  videoComposer,
}: Props) {
  const [video, setVideo] = useState(false);
  const showVideo = video && !boardMode;
  const panels = useRef<HTMLDivElement>(null);
  const rail = useRef<HTMLElement>(null);
  const [edges, setEdges] = useState({ back: false, next: false });

  useEffect(() => {
    const content = panels.current!;
    const stage = content.parentElement!;
    const resize = new ResizeObserver(([entry]) => {
      stage.style.height = entry.contentRect.height + "px";
    });
    resize.observe(content);
    return () => resize.disconnect();
  }, []);

  useEffect(() => {
    const row = rail.current!;
    function update() {
      const back = row.scrollLeft > 1;
      const next = row.scrollWidth - row.clientWidth - row.scrollLeft > 1;
      setEdges((prev) => (prev.back === back && prev.next === next ? prev : { back, next }));
    }
    const resize = new ResizeObserver(update);
    resize.observe(row);
    const items = new MutationObserver(update);
    items.observe(row, { childList: true });
    row.addEventListener("scroll", update);
    return () => {
      resize.disconnect();
      items.disconnect();
      row.removeEventListener("scroll", update);
    };
  }, []);

  function scroll(direction: number) {
    const row = rail.current!;
    row.scrollBy({
      left: direction * row.clientWidth * 0.85,
      behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches
        ? "instant"
        : "smooth",
    });
  }

  return (
    <section
      className="hero"
      data-mode={boardMode ? "canvas" : video ? "video" : "generate"}
      aria-label="创作"
    >
      <Wallpaper />
      <div className="hero-inner">
        <h1 className="hero-title">
          今天想<em>创作</em>什么？
        </h1>
        <fieldset className="creation-switch" aria-label="创作模式">
          <button
            aria-pressed={!boardMode && !video}
            onClick={() => {
              setVideo(false);
              setBoardMode(false);
            }}
          >
            <Sparkles size={17} />
            图片
          </button>
          <button
            aria-pressed={showVideo}
            onClick={() => {
              setVideo(true);
              setBoardMode(false);
            }}
          >
            <Film size={17} />
            视频
          </button>
          <button aria-pressed={boardMode} onClick={() => setBoardMode(true)}>
            <Workflow size={17} />
            画布
          </button>
        </fieldset>
        <div className="creation-stage">
          <div className="creation-panels" ref={panels}>
            <div className="board-reveal" inert={!boardMode}>
              <div className="board-window">
                <section className="board-rail" ref={rail} aria-label="画板与模板">
                  <button className="board-card board-card-create" onClick={() => create()}>
                    <span className="board-create-icon">
                      <Plus size={23} />
                    </span>
                    <strong>创建画板</strong>
                  </button>
                  {children}
                  {templates.map(({ title, ratio, art }) => (
                    <button
                      key={art.id}
                      className="board-card board-template"
                      aria-label={`使用${title}模板，画幅 ${ratio}`}
                      onClick={() =>
                        create(
                          { prompt: art.prompt, ratio },
                          "已带入模板提示词，请确认模型可用画幅",
                        )
                      }
                    >
                      <NearbyImage src={art.src} alt="" enabled={boardMode} />
                      <small>模板</small>
                      <strong>
                        {title}
                        <ArrowUpRight size={17} />
                      </strong>
                    </button>
                  ))}
                </section>
                {edges.back && (
                  <button
                    className="rail-back"
                    aria-label="向前浏览画板"
                    onClick={() => scroll(-1)}
                  >
                    <ChevronLeft size={18} />
                  </button>
                )}
                {edges.next && (
                  <button className="rail-next" aria-label="向后浏览画板" onClick={() => scroll(1)}>
                    <ChevronRight size={18} />
                  </button>
                )}
              </div>
            </div>
            <div className="creation-composers">
              <div className="image-panel" inert={showVideo}>
                {composer}
              </div>
              <div className="video-panel" inert={!showVideo}>
                <Activity mode={showVideo ? "visible" : "hidden"}>{videoComposer}</Activity>
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
