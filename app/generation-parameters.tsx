import { useRef, type ReactNode } from "react";
import { Popover } from "@base-ui/react/popover";
import { ChevronDown, Scan, SlidersHorizontal } from "lucide-react";
import { Select } from "./kelo/select";
import "./generation-parameters.css";

export function ParameterPanel({
  label,
  summary,
  children,
  className,
  trigger,
  disabled,
  open,
  onOpenChange,
}: {
  label: string;
  summary: string;
  children: ReactNode;
  className: string;
  trigger?: ReactNode;
  disabled?: boolean;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
  const container = useRef<HTMLElement | null>(null);
  return (
    <Popover.Root open={open} onOpenChange={onOpenChange}>
      <Popover.Trigger
        ref={(button: HTMLButtonElement | null) => {
          container.current = button?.closest("dialog") ?? null;
        }}
        className={className + " parameter-trigger"}
        aria-label={label + " " + summary}
        title={summary}
        disabled={disabled}
      >
        <SlidersHorizontal size={16} />
        <span>{trigger ?? summary}</span>
        <ChevronDown size={14} />
      </Popover.Trigger>
      <Popover.Portal container={container}>
        <Popover.Positioner
          className="parameter-positioner"
          align="start"
          sideOffset={8}
          positionMethod="fixed"
        >
          <Popover.Popup className="parameter-panel" aria-label={label}>
            {children}
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}

function RatioIcon({ ratio }: { ratio: string }) {
  const [w, h] = ratio.split(":").map(Number);
  if (!w || !h) return <Scan size={16} aria-hidden="true" />;
  const scale = 13 / Math.max(w, h);
  const width = w * scale;
  const height = h * scale;
  return (
    <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="none">
      <rect
        x={(16 - width) / 2}
        y={(16 - height) / 2}
        width={width}
        height={height}
        rx="1.6"
        stroke="currentColor"
        strokeWidth="1.3"
      />
    </svg>
  );
}

type Option<T> = { value: T; label: string };

export function ParameterOptions<T extends string | number>({
  label,
  options,
  value,
  onChange,
  ratios = false,
  maxSegments,
  unit,
}: {
  label: string;
  options: Option<T>[];
  value?: T;
  onChange: (value: T) => void;
  ratios?: boolean;
  maxSegments: number;
  unit?: string;
}) {
  if (!options.length) return null;
  const content = (option: Option<T>) => (
    <>
      {ratios && <RatioIcon ratio={String(option.value)} />}
      {option.label}
    </>
  );
  return (
    <div className="parameter-group">
      <span>{label}</span>
      {options.length > maxSegments ? (
        <Select
          aria-label={label}
          value={value ?? null}
          onChange={onChange}
          options={options.map((item) => ({ value: item.value, label: content(item) }))}
        />
      ) : (
        <fieldset
          className={ratios ? "parameter-strip ratios" : "parameter-strip"}
          aria-label={label}
        >
          {options.map((option) => (
            <button
              key={option.value}
              type="button"
              aria-pressed={value === option.value}
              aria-label={unit ? option.label + " " + unit : undefined}
              title={option.label}
              onClick={() => onChange(option.value)}
            >
              {content(option)}
            </button>
          ))}
        </fieldset>
      )}
    </div>
  );
}

export function RatioOptions({
  ratios,
  value,
  onChange,
  maxSegments,
}: {
  ratios: string[];
  value?: string;
  onChange: (ratio: string) => void;
  maxSegments: number;
}) {
  const aspect = (ratio: string) => {
    if (!ratio) return Infinity;
    const [w, h] = ratio.split(":").map(Number);
    return w / h;
  };
  const options = [...ratios]
    .sort((a, b) => aspect(b) - aspect(a))
    .map((ratio) => ({ value: ratio, label: ratio || "自动" }));
  return (
    <ParameterOptions
      label="比例"
      ratios
      options={options}
      value={value}
      onChange={onChange}
      maxSegments={maxSegments}
    />
  );
}
