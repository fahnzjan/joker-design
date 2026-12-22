import { useEffect, useId, useRef, useState } from "react";
import { Info, Palette } from "lucide-react";
import { api } from "./account";
import type { PromptPreset } from "./workflow";

const pageSize = 12;

type Props = {
  hidden: boolean;
  selection?: PromptPreset;
  onSelect: (selection?: PromptPreset) => void;
};

export function PresetStyles({ hidden, selection, onSelect }: Props) {
  const descriptionId = useId();
  const [items, setItems] = useState<PromptPreset[]>([]);
  const [failedPage, setFailedPage] = useState(0);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const firstPage = useRef("");
  const pending = useRef<AbortController | null>(null);

  async function load(page: number) {
    if (pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    setLoading(true);
    try {
      const result = await api<{ data: PromptPreset[]; total: number }>(
        `/presets?page=${page}&page_size=${pageSize}`,
        undefined,
        controller.signal,
      );
      if (controller.signal.aborted) return;
      if (page === 1) {
        // Keep the scroll position and appended pages when returning to an unchanged catalog.
        const signature = JSON.stringify(result);
        if (signature !== firstPage.current) {
          firstPage.current = signature;
          setItems(result.data);
        }
      } else {
        setItems((prev) => [...prev, ...result.data]);
      }
      setTotal(result.total);
      setFailedPage(0);
    } catch {
      if (!controller.signal.aborted) setFailedPage(page);
    } finally {
      if (pending.current === controller) {
        pending.current = null;
        setLoading(false);
      }
    }
  }

  useEffect(() => {
    if (hidden) return;
    const refresh = () => void load(1);
    refresh();
    window.addEventListener("focus", refresh);
    return () => {
      pending.current?.abort();
      pending.current = null;
      window.removeEventListener("focus", refresh);
    };
  }, [hidden]);

  const more = items.length < total;
  const next = () => void load(failedPage || 1 + Math.floor(items.length / pageSize));

  useEffect(() => {
    if (!selection || !firstPage.current) return;
    const updated = items.find((item) => item.id === selection.id);
    // A missing item may still be on a later page. Only clear it after the last page.
    if (updated !== selection && (updated || !more)) onSelect(updated);
  }, [items, more, selection, onSelect]);

  // Keep a later-page selection visible and removable when returning to the home page.
  const options =
    selection && !items.some((item) => item.id === selection.id) ? [selection, ...items] : items;
  const description = selection?.description?.trim();
  if (!options.length && !failedPage) return null;
  return (
    <>
      <section
        className="preset-styles"
        aria-label="预设风格"
        inert={hidden}
        onScroll={({ currentTarget: row }) => {
          if (
            !hidden &&
            more &&
            !failedPage &&
            !loading &&
            row.scrollLeft + row.clientWidth >= row.scrollWidth - 120
          )
            next();
        }}
      >
        <Palette size={17} />
        {options.map((item) => (
          <button
            key={item.id}
            title={item.description?.trim() || item.name}
            aria-describedby={selection?.id === item.id && description ? descriptionId : undefined}
            aria-pressed={selection?.id === item.id}
            onClick={() => onSelect(selection?.id === item.id ? undefined : item)}
          >
            <span>{item.name}</span>
          </button>
        ))}
        {(failedPage || more) && (
          <button onClick={next} disabled={loading}>
            {failedPage ? "重新加载预设" : loading ? "加载中…" : "加载更多"}
          </button>
        )}
      </section>
      <div id={descriptionId} className="preset-description" inert={hidden} aria-live="polite">
        {description && (
          <p key={selection?.id}>
            <Info size={15} aria-hidden="true" />
            <span>{description}</span>
          </p>
        )}
      </div>
    </>
  );
}
