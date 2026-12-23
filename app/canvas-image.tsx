import Image from "next/image";
import { useEffect, useState } from "react";
import {
  imageLevels,
  workspaceImage,
  type PreviewCache,
  type Screen,
  type Size,
} from "./image-levels";
import type { Bounds } from "./workflow";
import type { RunningJob } from "./image-jobs";
import { GenerationCharge, useChargeFinish } from "./generation-charge";

type Layer = { url: string; size: Size; detail?: ReturnType<typeof imageLevels>["detail"] };

function useLayer(cache: PreviewCache, path: string, detail?: Layer["detail"]) {
  const [layer, setLayer] = useState<Layer | null>();
  const { query, left, top, width: fractionW, height: fractionH } = detail ?? {};
  if (!path && layer !== undefined) setLayer(undefined);
  useEffect(() => {
    if (!path) return;
    const ctrl = new AbortController();
    const { signal } = ctrl;
    async function load() {
      let url: string | undefined;
      try {
        const { width, height, blob } = await cache.load(path, signal);
        if (signal.aborted) return;
        const img = new window.Image();
        url = URL.createObjectURL(blob);
        img.src = url;
        await img.decode();
        if (signal.aborted) return;
        const placement =
          query && left !== undefined && top !== undefined && fractionW && fractionH
            ? { query, left, top, width: fractionW, height: fractionH }
            : undefined;
        setLayer({ url, size: { width, height }, detail: placement });
        url = undefined;
      } catch {
        if (!signal.aborted) setLayer(null);
      } finally {
        if (url) URL.revokeObjectURL(url);
      }
    }
    const timer = setTimeout(load, query ? 110 : 35);
    return () => {
      clearTimeout(timer);
      ctrl.abort();
    };
  }, [cache, path, query, left, top, fractionW, fractionH]);
  useEffect(() => {
    if (layer) return () => URL.revokeObjectURL(layer.url);
  }, [layer]);
  return layer;
}

type Props = {
  src: string;
  alt: string;
  pending: boolean;
  cache: PreviewCache;
  screen: Screen;
  box: Bounds;
  size?: Size;
  measure: (width: number, height: number) => void;
};

export function ImageNode({
  job,
  result,
  visible,
  ...props
}: Props & { job?: RunningJob; result?: string; visible: boolean }) {
  const finishing = useChargeFinish(!!job, result, job?.preview);
  const source = job?.preview ?? finishing?.preview ?? props.src;
  // Decode the result behind the last fill. Keep the keyed image mounted
  // when it becomes visible so workspace previews are not requested twice.
  const sources = finishing && props.src !== source ? [source, props.src] : [source];
  return (
    <>
      {visible &&
        sources.map(
          (src, index) =>
            src && (
              <div
                key={src}
                style={{ position: "absolute", inset: 0, visibility: index ? "hidden" : "visible" }}
              >
                <CanvasImage
                  {...props}
                  src={src}
                  pending={props.pending && !job && !finishing}
                  size={src === props.src ? props.size : undefined}
                  measure={(width, height) => {
                    if (src === props.src) props.measure(width, height);
                  }}
                />
              </div>
            ),
        )}
      {(job || finishing) && (
        <GenerationCharge
          label={job && !job.started ? "等待生成" : "图片生成中"}
          progress={job?.progress}
          estimatedProgress={job?.estimatedProgress}
          finishing={!!finishing}
        />
      )}
    </>
  );
}

function CanvasImage(props: Props) {
  const { src, alt, pending, measure } = props;
  const [fallback, setFallback] = useState(false);
  if (fallback || !workspaceImage.test(src)) {
    return (
      <Image
        fill
        unoptimized
        loading="eager"
        draggable={false}
        src={src}
        alt={alt}
        className={pending ? "pending-image" : ""}
        onLoad={(e) => measure(e.currentTarget.naturalWidth, e.currentTarget.naturalHeight)}
      />
    );
  }
  return <WorkspaceImage {...props} fallback={() => setFallback(true)} />;
}

function WorkspaceImage({
  src,
  alt,
  pending,
  cache,
  screen,
  box,
  size,
  measure,
  fallback,
}: Props & { fallback: () => void }) {
  const { base, detail } = imageLevels(box, screen, size);
  const preview = useLayer(cache, src + "?preview=" + base);
  const region = useLayer(cache, detail ? src + detail.query : "", detail);
  useEffect(() => {
    if (preview === null || (detail && region === null)) fallback();
    else if (preview && !size) measure(preview.size.width, preview.size.height);
  }, [preview, size, measure, fallback, region, detail]);

  const tile = detail && region?.detail;
  const x = (tile?.left ?? 0) * 100,
    y = (tile?.top ?? 0) * 100;
  const w = (tile?.width ?? 0) * 100,
    h = (tile?.height ?? 0) * 100;
  // Punch out the detail window so transparent artwork is composited once.
  const clipPath = tile
    ? `polygon(evenodd,0 0,100% 0,100% 100%,0 100%,0 0,${x}% ${y}%,${x + w}% ${y}%,${x + w}% ${y + h}%,${x}% ${y + h}%,${x}% ${y}%)`
    : undefined;
  return (
    <div
      className={pending ? "pending-image" : undefined}
      style={{ position: "absolute", inset: 0 }}
    >
      {preview && (
        <Image
          fill
          unoptimized
          loading="eager"
          src={preview.url}
          alt={alt}
          draggable={false}
          style={{ clipPath }}
        />
      )}
      {tile && (
        <Image
          unoptimized
          loading="eager"
          src={region.url}
          alt=""
          draggable={false}
          width={1}
          height={1}
          className="node-detail"
          style={{
            position: "absolute",
            left: x + "%",
            top: y + "%",
            width: w + "%",
            height: h + "%",
          }}
        />
      )}
    </div>
  );
}
