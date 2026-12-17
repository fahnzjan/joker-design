import { useState, useSyncExternalStore } from "react";
import Image from "next/image";
import {
  Check,
  ChevronDown,
  Grid2X2,
  Heart,
  LayoutGrid,
  Search,
  X,
  ImageOff,
  ArrowUpRight,
} from "lucide-react";
import { categories, type Artwork } from "./gallery";

function watchWidth(callback: () => void) {
  window.addEventListener("resize", callback);
  return () => window.removeEventListener("resize", callback);
}

function columnCount() {
  if (window.innerWidth < 680) return 2;
  if (window.innerWidth < 980) return 3;
  if (window.innerWidth < 1220) return 4;
  return 5;
}

type Props = {
  title: string;
  items: Artwork[];
  favorites: string[];
  toggleFavorite: (art: Artwork) => void;
  open: (art: Artwork) => void;
  remix: (art: Artwork) => void;
  discover: () => void;
  explore: boolean;
};

export function Collection({
  title,
  items,
  favorites,
  toggleFavorite,
  open,
  remix,
  discover,
  explore,
}: Props) {
  const [category, setCategory] = useState(categories[0]);
  const [query, setQuery] = useState("");
  const [compact, setCompact] = useState(false);
  const [layoutMenu, setLayoutMenu] = useState(false);

  const columns = useSyncExternalStore(watchWidth, columnCount, () => 5);
  const filtered = items.filter(
    (art) =>
      (category === categories[0] || art.tags.includes(category)) &&
      [art.title, art.prompt, art.id, ...art.tags]
        .join(" ")
        .toLowerCase()
        .includes(query.trim().toLowerCase()),
  );

  return (
    <section className="collection" aria-label={title}>
      <div className="section-head">
        <h2>{title}</h2>
        <label className="search">
          <Search size={17} />
          <input
            value={query}
            placeholder={explore ? "搜索灵感" : "搜索作品"}
            maxLength={80}
            aria-label="搜索"
            onChange={(event) => setQuery(event.target.value)}
          />
          {query && (
            <button aria-label="清除搜索" onClick={() => setQuery("")}>
              <X size={15} />
            </button>
          )}
        </label>
        <div
          className="layout-control"
          onBlur={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget)) setLayoutMenu(false);
          }}
        >
          <button
            className="layout-button"
            aria-label="切换布局"
            aria-expanded={layoutMenu}
            onClick={() => setLayoutMenu(!layoutMenu)}
          >
            {compact ? <Grid2X2 size={18} /> : <LayoutGrid size={18} />} <ChevronDown size={14} />
          </button>
          {layoutMenu && (
            <div className="menu right">
              {["瀑布流", "方格"].map((name, index) => (
                <button
                  key={name}
                  onClick={() => {
                    setCompact(!!index);
                    setLayoutMenu(false);
                  }}
                >
                  {name} {compact === !!index && <Check size={15} />}
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
      {explore && (
        <div className="categories">
          {categories.map((name) => (
            <button key={name} aria-pressed={category === name} onClick={() => setCategory(name)}>
              {name}
            </button>
          ))}
        </div>
      )}
      {!filtered.length && (
        <div className="empty">
          <ImageOff size={32} />
          <p>
            {items.length
              ? "没有找到匹配的作品"
              : title === "我的收藏"
                ? "还没有收藏，点击作品上的爱心即可收藏"
                : "生成的图片和构图预览会保存在这里"}
          </p>
          <button
            onClick={() => {
              setCategory(categories[0]);
              setQuery("");
              if (!items.length) discover();
            }}
          >
            {items.length ? "清除筛选" : "去逛灵感广场"}
          </button>
        </div>
      )}
      <div className={"gallery" + (compact ? " compact" : "")}>
        {Array.from({ length: columns }, (_, col) => (
          <div className="column" key={col}>
            {filtered.map((art, index) => {
              if (index % columns !== col) return null;
              const liked = favorites.includes(art.id);
              return (
                <article
                  className="art-card"
                  key={art.id}
                  style={{ aspectRatio: compact ? "1" : art.ratio.replace(":", "/") }}
                >
                  <button
                    className="art-open"
                    onClick={() => open(art)}
                    aria-label={"查看" + art.title}
                  >
                    <Image
                      src={art.src}
                      unoptimized
                      alt={art.title}
                      loading={index < 5 ? "eager" : "lazy"}
                      fill
                    />
                  </button>
                  {art.preview && <span className="tag">预览</span>}
                  <button
                    className="favorite"
                    aria-label={liked ? "取消收藏" : "收藏作品"}
                    aria-pressed={liked}
                    onClick={() => toggleFavorite(art)}
                  >
                    <Heart size={18} fill={liked ? "currentColor" : "none"} />
                  </button>
                  <div className="art-caption">
                    <span>{art.title}</span>
                    <button onClick={() => remix(art)}>
                      做同款 <ArrowUpRight size={15} />
                    </button>
                  </div>
                </article>
              );
            })}
          </div>
        ))}
      </div>
    </section>
  );
}
