<template>
  <div
    class="mira-sheet"
    :data-density="density"
    :style="{ '--actions-width': actionWidth + 'px' }"
  >
    <SheetToolbar
      v-model:query="query"
      v-model:sort="sort"
      v-model:density="density"
      :columns="optionalColumns"
      :hidden-keys="hiddenKeys"
      :loading="loading"
      :filter-count="filterCount"
      :sorts="sorts"
      :placeholder="placeholder"
      :search-label="searchLabel || placeholder"
      :create-label="createLabel"
      @toggle-column="toggleColumn"
      @reset-columns="resetColumns"
      @refresh="emit('refresh')"
      @create="emit('create')"
      @clear-filters="emit('resetFilters', false)"
    >
      <slot name="filters" />
      <label
        >状态
        <el-select
          v-model="status"
          aria-label="状态"
          placeholder="全部状态"
          clearable
          value-on-clear=""
        >
          <el-option label="启用中" value="enabled" />
          <el-option label="已停用" value="disabled" />
        </el-select>
      </label>
    </SheetToolbar>
    <el-alert v-if="error" type="error" show-icon :closable="false" :title="error" />

    <div
      ref="scrollArea"
      class="sheet-scroll"
      tabindex="0"
      :aria-label="title + '表格'"
      :aria-busy="loading"
    >
      <table
        :aria-label="title"
        :style="{ minWidth: 'calc(' + minWidth + 'px + var(--actions-width))' }"
      >
        <colgroup>
          <col style="width: 44px" />
          <col
            v-for="col in visible"
            :key="col.key"
            :style="{ width: col.key === stretch ? 'auto' : col.width + 'px' }"
          />
          <col style="width: var(--actions-width)" />
        </colgroup>
        <thead>
          <tr>
            <th scope="col" class="row-index">序号</th>
            <th
              v-for="col in visible"
              :key="col.key"
              :data-field="col.key"
              scope="col"
              :class="col.align"
              :aria-sort="direction(col.key)"
            >
              {{ col.label }}
              <SortUp v-if="direction(col.key) === 'ascending'" class="sort-mark" />
              <SortDown v-if="direction(col.key) === 'descending'" class="sort-mark" />
            </th>
            <th scope="col" class="action">操作</th>
          </tr>
        </thead>
        <tbody v-if="!error">
          <tr v-for="(row, index) in pagedRows" :key="row.id">
            <th scope="row" class="row-index">{{ rangeStart + index }}</th>
            <td
              v-for="col in visible"
              :key="col.key"
              :data-field="col.key"
              :class="[col.align, { 'prompt-cell': col.key === 'prompt' }]"
            >
              <slot :name="`cell-${col.key}` as const" :row="row">
                <span
                  v-if="col.key === 'status'"
                  class="pill status"
                  :class="row.disabled ? 'info' : 'success'"
                >
                  {{ row.disabled ? "已停用" : "启用中" }}
                </span>
              </slot>
            </td>
            <td class="action">
              <div class="actions"><slot name="actions" :row="row" /></div>
            </td>
          </tr>
        </tbody>
      </table>
      <SheetEmpty
        v-if="!total || error"
        :variant="storageKey"
        :title="emptyTitle"
        :create-label="createLabel"
        :loading="loading"
        :error="error"
        :filtered="Boolean(filterCount || query.trim())"
        @refresh="emit('refresh')"
        @reset="emit('resetFilters', true)"
        @create="emit('create')"
      />
    </div>
    <SheetFooter
      v-model:page="currentPage"
      v-model:size="currentPageSize"
      :total="total"
      :notice="notice"
      :hint="hint"
    />
  </div>
</template>

<script setup lang="ts" generic="T extends { id: string; name: string; disabled: boolean }">
import { computed, ref, watch } from "vue";
import { useElementSize } from "@vueuse/core";
import { SortUp, SortDown } from "@/icons";
import SheetToolbar from "./SheetToolbar.vue";
import SheetEmpty from "./SheetEmpty.vue";
import SheetFooter from "./SheetFooter.vue";
import { useMiraTable, type MiraField } from "./useMiraTable";

const props = withDefaults(
  defineProps<{
    storageKey: "presets" | "tokens" | "users";
    title: string;
    data: T[];
    columns: MiraField[];
    placeholder: string;
    searchLabel?: string;
    filterCount: number;
    createLabel: string;
    loading: boolean;
    error: string;
    notice: string;
    hint?: string;
    emptyTitle: string;
    actionWidth?: number;
    serverTotal: number;
  }>(),
  { actionWidth: 104 },
);

const emit = defineEmits<{ refresh: []; create: []; resetFilters: [clearSearch: boolean] }>();
defineSlots<{
  filters?(): unknown;
  actions(props: { row: T }): unknown;
  [key: `cell-${string}`]: (props: { row: T }) => unknown;
}>();
const status = defineModel<"" | "enabled" | "disabled">("status", { required: true });
const query = defineModel<string>("query", { required: true });
const sort = defineModel<string>("sort", { default: "default" });
const page = defineModel<number>("page", { default: 1 });
const pageSize = defineModel<number>("pageSize", { default: 20 });
const density = ref("normal");
const scrollArea = ref<HTMLElement>();
const sorts = [
  { key: "default", label: "默认顺序" },
  { key: "asc", label: "名称升序" },
  { key: "desc", label: "名称降序" },
  { key: "enabled", label: "启用优先" },
  { key: "disabled", label: "停用优先" },
];
const direction = (key: string) => {
  if (key === "name" && sort.value === "asc") return "ascending";
  if (key === "name" && sort.value === "desc") return "descending";
  return undefined;
};
const optionalColumns = computed(() => props.columns.filter((col) => col.key !== "name"));
const {
  hiddenKeys,
  toggleColumn,
  resetColumns,
  isColumnVisible,
  currentPage,
  currentPageSize,
  total,
  pagedRows,
  rangeStart,
} = useMiraTable<T>({
  storageKey: props.storageKey,
  page,
  pageSize,
  get serverTotal() {
    return props.serverTotal;
  },
  get columns() {
    return optionalColumns.value;
  },
  get data() {
    return props.data;
  },
});
// 窄屏时保证整格文字可滚到左右固定列之间。
const { width } = useElementSize(scrollArea);
const visible = computed(() => {
  const available = width.value
    ? Math.max(160, Math.floor(width.value) - 44 - props.actionWidth)
    : Infinity;
  return props.columns
    .filter((col) => col.key === "name" || isColumnVisible(col.key))
    .map((col) => ({ ...col, width: Math.min(col.width, available) }));
});
const stretch = computed(() => visible.value.find((col) => col.stretch)?.key ?? "name");
const minWidth = computed(() => visible.value.reduce((width, col) => width + col.width, 44));

const resetPage = () => {
  currentPage.value = 1;
  if (scrollArea.value) scrollArea.value.scrollTop = 0;
};
watch([query, status, sort, currentPageSize], resetPage);
watch(currentPage, () => {
  if (scrollArea.value) scrollArea.value.scrollTop = 0;
});
defineExpose({ resetPage });
</script>

<style scoped lang="scss">
.sheet-scroll {
  scroll-padding-inline: 44px var(--actions-width);
}
.actions {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 14px;
  :deep(button) {
    color: var(--sheet-blue);
    padding: 0;
    height: 32px;
    &:hover {
      text-decoration: underline;
    }
    &:disabled {
      opacity: 0.5;
      cursor: wait;
    }
    &.danger {
      color: var(--el-color-danger);
    }
  }
}
</style>
