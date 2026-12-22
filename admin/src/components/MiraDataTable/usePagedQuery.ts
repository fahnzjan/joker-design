import { onActivated, onDeactivated, onMounted, onUnmounted, ref, watch } from "vue";

// One request per change, even when changing a filter also resets the page.
export function usePagedQuery<Q extends { q?: string }, R extends { total: number }>(
  query: () => Q,
  request: (query: Q, signal: AbortSignal) => Promise<R>,
  update: (result: R) => void,
  canRefresh: () => boolean,
) {
  const total = ref(0);
  const loading = ref(false);
  const errorMessage = ref("");
  const revision = ref(0);
  const active = ref(true);
  const refresh = () => {
    revision.value++;
  };
  const onFocus = () => {
    if (active.value && canRefresh()) refresh();
  };
  onMounted(() => window.addEventListener("focus", onFocus));
  onUnmounted(() => window.removeEventListener("focus", onFocus));
  onActivated(() => {
    active.value = true;
  });
  onDeactivated(() => {
    active.value = false;
  });

  watch(
    [query, revision, active] as const,
    ([params], [previous], onCleanup) => {
      if (!active.value) return;
      const controller = new AbortController();
      const { signal } = controller;
      loading.value = true;
      errorMessage.value = "";
      const timer = window.setTimeout(
        async () => {
          try {
            const result = await request(params, signal);
            if (signal.aborted) return;
            update(result);
            total.value = result.total;
          } catch (err) {
            if (!signal.aborted)
              errorMessage.value = err instanceof Error ? err.message : "加载列表失败，请重试。";
          } finally {
            if (!signal.aborted) loading.value = false;
          }
        },
        previous && previous.q !== params.q && params.q ? 250 : 0,
      );
      onCleanup(() => {
        window.clearTimeout(timer);
        controller.abort();
      });
    },
    { immediate: true },
  );

  return { total, loading, errorMessage, refresh };
}
