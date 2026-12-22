import { computed, ref, watch, type Ref } from "vue";

export interface MiraColumnOption {
  key: string;
  label: string;
  defaultHidden?: boolean;
}

export interface MiraField extends MiraColumnOption {
  width: number;
  align?: "center" | "number";
  stretch?: boolean;
}

export function useMiraTable<T>(props: {
  storageKey: string;
  columns: readonly MiraColumnOption[];
  data: readonly T[];
  defaultPageSize?: number;
  page?: Ref<number>;
  pageSize?: Ref<number>;
  serverTotal: number;
}) {
  // 列显隐持久化
  const storageFullKey = computed(() => `mira:admin:columns:${props.storageKey}`);
  const defaultHiddenKeys = computed(() =>
    props.columns.filter((c) => c.defaultHidden).map((c) => c.key),
  );

  const loadHiddenColumns = (): string[] => {
    try {
      const raw = localStorage.getItem(storageFullKey.value);
      if (!raw) return [...defaultHiddenKeys.value];
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        return parsed.filter((v): v is string => typeof v === "string");
      }
    } catch {
      // Ignore storage read failures
    }
    return [...defaultHiddenKeys.value];
  };

  const hiddenKeys = ref<string[]>(loadHiddenColumns());

  const persistHidden = (next: string[]) => {
    hiddenKeys.value = next;
    try {
      const isDefault =
        next.length === defaultHiddenKeys.value.length &&
        next.every((k) => defaultHiddenKeys.value.includes(k));
      if (isDefault) localStorage.removeItem(storageFullKey.value);
      else localStorage.setItem(storageFullKey.value, JSON.stringify(next));
    } catch {
      // Ignore storage write failures
    }
  };

  const toggleColumn = (key: string, visible: boolean) => {
    const next = visible
      ? hiddenKeys.value.filter((k) => k !== key)
      : [...new Set([...hiddenKeys.value, key])];
    persistHidden(next);
  };

  const resetColumns = () => {
    persistHidden([...defaultHiddenKeys.value]);
  };

  const isColumnVisible = (key: string) => !hiddenKeys.value.includes(key);

  // 分页逻辑
  const currentPage = props.page ?? ref(1);
  const currentPageSize = props.pageSize ?? ref(props.defaultPageSize ?? 20);

  const total = computed(() => props.serverTotal);
  const maxPage = computed(() => Math.max(1, Math.ceil(total.value / currentPageSize.value)));

  watch([total, currentPageSize], () => {
    if (currentPage.value > maxPage.value) {
      currentPage.value = maxPage.value;
    }
  });

  const pagedRows = computed(() => props.data);

  const rangeStart = computed(() =>
    total.value === 0 ? 0 : (currentPage.value - 1) * currentPageSize.value + 1,
  );
  const rangeEnd = computed(() => Math.min(currentPage.value * currentPageSize.value, total.value));

  return {
    hiddenKeys,
    toggleColumn,
    resetColumns,
    isColumnVisible,
    currentPage,
    currentPageSize,
    total,
    pagedRows,
    rangeStart,
    rangeEnd,
  };
}
