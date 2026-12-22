<template>
  <SheetToolbar
    v-model:query="query"
    v-model:sort="sort"
    v-model:density="density"
    :columns="columns"
    :hidden-keys="hiddenKeys"
    :loading="loading"
    :filter-count="filterCount"
    :sorts="sorts"
    placeholder="搜索记录"
    search-label="搜索本地编号、提示词、用户名、模型或令牌"
    @toggle-column="(key, visible) => emit('toggleColumn', key, visible)"
    @reset-columns="emit('resetColumns')"
    @refresh="emit('refresh')"
    @clear-filters="emit('clearFilters')"
  >
    <div v-if="userId" class="user-filter">
      <span>用户 ID　{{ userId }}</span>
      <el-button link type="primary" @click="emit('clearUser')">移除</el-button>
    </div>
    <label
      >生成状态
      <el-select
        v-model="status"
        clearable
        value-on-clear=""
        placeholder="全部状态"
        aria-label="生成状态"
      >
        <el-option label="成功" value="completed" />
        <el-option label="生成中" value="processing" />
        <el-option label="失败" value="failed" />
      </el-select>
    </label>
    <label
      >任务类型
      <el-select
        v-model="kind"
        clearable
        value-on-clear=""
        placeholder="全部类型"
        aria-label="任务类型"
      >
        <el-option label="图片生成" value="image" />
        <el-option label="视频生成" value="video" />
      </el-select>
    </label>
    <label
      >生成模型
      <el-select
        v-model="model"
        clearable
        value-on-clear=""
        filterable
        placeholder="全部模型"
        aria-label="生成模型"
      >
        <el-option v-for="item in models" :key="item" :label="item" :value="item" />
      </el-select>
    </label>
    <div>创建时间</div>
    <div v-if="narrowScreen" class="mobile-dates">
      <input
        type="date"
        aria-label="开始日期"
        :value="dateRange?.[0]"
        :max="dateRange?.[1]"
        @change="setDate(0, $event)"
      />
      至
      <input
        type="date"
        aria-label="结束日期"
        :value="dateRange?.[1]"
        :min="dateRange?.[0]"
        @change="setDate(1, $event)"
      />
    </div>
    <el-date-picker
      v-else
      v-model="dateRange"
      type="daterange"
      unlink-panels
      range-separator="至"
      start-placeholder="开始日期"
      end-placeholder="结束日期"
      value-format="YYYY-MM-DD"
      :shortcuts="dateShortcuts"
      style="width: 100%"
    />
    <small>按本地时间筛选，包含起止当天。系统保留最近 2,000 条记录。</small>
  </SheetToolbar>
</template>

<script setup lang="ts">
import { computed } from "vue";
import { useMediaQuery } from "@vueuse/core";
import SheetToolbar from "@/components/MiraDataTable/SheetToolbar.vue";
import type { MiraColumnOption } from "@/components/MiraDataTable/useMiraTable";

const props = defineProps<{
  columns: MiraColumnOption[];
  hiddenKeys: string[];
  models: string[];
  userId: string;
  loading: boolean;
}>();
const emit = defineEmits<{
  refresh: [];
  clearFilters: [];
  clearUser: [];
  resetColumns: [];
  toggleColumn: [key: string, visible: boolean];
}>();
const query = defineModel<string>("query", { required: true });
const status = defineModel<string>("status", { required: true });
const kind = defineModel<string>("kind", { required: true });
const model = defineModel<string>("model", { required: true });
const dateRange = defineModel<[string, string] | null>("dateRange", { required: true });
const sort = defineModel<string>("sort", { required: true });
const density = defineModel<string>("density", { required: true });
const filterCount = computed(
  () =>
    [status.value, kind.value, model.value, dateRange.value?.length, props.userId].filter(Boolean)
      .length,
);
const sorts = [
  { key: "default", label: "默认顺序" },
  { key: "newest", label: "创建时间从新到旧" },
  { key: "oldest", label: "创建时间从旧到新" },
  { key: "most", label: "Token 从高到低" },
  { key: "least", label: "Token 从低到高" },
];
const narrowScreen = useMediaQuery("(max-width: 800px)");
function setDate(index: 0 | 1, event: Event) {
  const range: [string, string] = dateRange.value ? [...dateRange.value] : ["", ""];
  range[index] = (event.target as HTMLInputElement).value;
  dateRange.value = range[0] || range[1] ? range : null;
}
const dateShortcuts = [1, 7, 30].map((days) => ({
  text: days === 1 ? "今天" : `近 ${days} 天`,
  value: () => {
    const start = new Date();
    start.setDate(start.getDate() - days + 1);
    return [start, new Date()];
  },
}));
</script>

<style scoped lang="scss">
.user-filter {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}
.mobile-dates {
  display: grid;
  align-items: center;
  grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr);
  gap: 5px;
  input {
    width: 100%;
    min-width: 0;
    padding: 5px 3px;
    color: inherit;
    background: transparent;
    border: 1px solid var(--el-border-color);
    border-radius: 4px;
  }
}
</style>
