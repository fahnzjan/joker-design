"use client";

import { useState, useSyncExternalStore } from "react";
import { NearbyImage } from "./nearby-image";
import { useStudio } from "./studio-shell";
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
import { artworks, cover, categories, type Artwork } from "./gallery";

function watchWidth(callback: () => void) {
  window.addEventListener("resize", callback);
  return () => window.removeEventListener("resize", callback);
}

function columnCount() {
  if (window.innerWidth < 360) return 1;
  if (window.innerWidth < 680) return 2;
  if (window.innerWidth < 1024) return 3;
  return 4;
}

type Props = {
  title: string;
  items: Artwork[];
  favorites: string[];
  toggleFavorite: (art: Artwork) => void;
  open: (items: Artwork[], index: number) => void;
  remix: (art: Artwork) => void;
  discover: () => void;
  explore: boolean;
};

const primaryCategories = categories.slice(0, 5);
const overflowCategories = categories.slice(5);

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
  const [moreMenu, setMoreMenu] = useState(false);

  const columns = useSyncExternalStore(watchWidth, columnCount, () => 4);
  const overflowActive = overflowCategories.includes(category);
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
        <div className="section-head-left">
          <h2>{title}</h2>
          {explore && (
            <div className="categories-inline" role="tablist" aria-label="灵感分类">
              {primaryCategories.map((name) => (
                <button
                  key={name}
                  type="button"
                  aria-pressed={category === name}
                  onClick={() => {
                    setCategory(name);
                    setMoreMenu(false);
                  }}
                >
                  {name}
                </button>
              ))}
              {overflowCategories.length > 0 && (
                <div
                  className="category-more-wrap"
                  onBlur={(event) => {
                    if (!event.currentTarget.contains(event.relatedTarget)) setMoreMenu(false);
                  }}
                >
                  <button
                    type="button"
                    className="category-more-btn"
                    aria-pressed={overflowActive}
                    aria-expanded={moreMenu}
                    onClick={() => setMoreMenu((open) => !open)}
                  >
                    <span>{overflowActive ? category : "更多"}</span>
                    <ChevronDown size={14} aria-hidden="true" />
                  </button>
                  {moreMenu && (
                    <div className="menu">
                      {overflowCategories.map((name) => (
                        <button
                          key={name}
                          type="button"
                          onClick={() => {
                            setCategory(name);
                            setMoreMenu(false);
                          }}
                        >
                          {name}
                          {category === name && <Check size={15} />}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
        <div className="section-head-right">
          <label className="search">
            <Search size={16} />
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
              {compact ? <Grid2X2 size={18} /> : <LayoutGrid size={18} />}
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
      </div>
      {explore && (
        <div className="categories categories-mobile" aria-label="灵感分类">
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
                : "生成的图片会保存在这里"}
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
                  style={{ aspectRatio: compact || !art.ratio ? "1" : art.ratio.replace(":", "/") }}
                >
                  <button
                    className="art-open"
                    onClick={() => open(filtered, index)}
                    aria-label={"查看" + art.title}
                  >
                    <NearbyImage src={art.src} alt={art.title} />
                  </button>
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

export function Gallery({ view }: { view: "inspiration" | "works" | "favorites" }) {
  const { collection, history, ready } = useStudio();
  if (view === "inspiration")
    return <Collection {...collection} title="灵感广场" items={artworks} explore />;
  if (!ready) return <output className="empty">正在加载…</output>;
  const works = view === "works";
  const items = works
    ? history
    : [...artworks, cover, ...history].filter((item) => collection.favorites.includes(item.id));
  return (
    <Collection
      {...collection}
      title={works ? "我的作品" : "我的收藏"}
      items={items}
      explore={false}
    />
  );
}
