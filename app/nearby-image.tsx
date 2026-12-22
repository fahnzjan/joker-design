import Image from "next/image";
import { useEffect, useRef, useState } from "react";

// Native lazy loading reaches several screens ahead, including collapsed carousels.
export function NearbyImage({
  src,
  alt,
  enabled = true,
}: {
  src: string;
  alt: string;
  enabled?: boolean;
}) {
  const placeholder = useRef<HTMLSpanElement>(null);
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const node = placeholder.current;
    if (!enabled || !node) return;
    if (!window.IntersectionObserver) {
      const frame = requestAnimationFrame(() => setVisible(true));
      return () => cancelAnimationFrame(frame);
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          observer.disconnect();
          setVisible(true);
        }
      },
      { rootMargin: "120px" },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [enabled]);
  return visible ? (
    <Image src={src} alt={alt} fill unoptimized loading="eager" />
  ) : (
    <span aria-hidden="true" ref={placeholder} style={{ position: "absolute", inset: 0 }} />
  );
}
