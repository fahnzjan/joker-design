<template>
  <div class="sheet-toolbar" role="group" aria-label="表格工具">
    <div class="tool-group" role="group" aria-label="视图设置">
      <el-popover placement="bottom-start" trigger="click" :width="220">
        <template #reference>
          <button class="tool" aria-label="字段配置" title="字段配置">
            <ColumnsIcon /> <span>字段配置</span>
          </button>
        </template>
        <div class="panel-title">
          显示字段
          <el-button link type="primary" size="small" @click="emit('resetColumns')"
            >恢复默认</el-button
          >
        </div>
        <div class="field-list">
          <el-checkbox
            v-for="col in columns"
            :key="col.key"
            :model-value="!hiddenKeys.includes(col.key)"
            @change="emit('toggleColumn', col.key, Boolean($event))"
            >{{ col.label }}</el-checkbox
          >
        </div>
      </el-popover>
      <el-dropdown trigger="click" @command="density = $event">
        <button class="tool" aria-label="行高" title="行高">
          <LineHeightIcon /><span>行高</span>
        </button>
        <template #dropdown>
          <el-dropdown-menu>
            <el-dropdown-item v-for="(text, value) in densities" :key="value" :command="value">
              <span class="menu-option">{{ text }}<Check v-if="density === value" /></span>
            </el-dropdown-item>
          </el-dropdown-menu>
        </template>
      </el-dropdown>
    </div>
    <div class="tool-group" role="group" aria-label="数据操作">
      <el-popover placement="bottom-start" trigger="click" width="min(352px, calc(100vw - 24px))">
        <template #reference>
          <button class="tool" :class="{ active: filterCount }" aria-label="筛选" title="筛选">
            <FilterIcon /><span>筛选</span><b v-if="filterCount">{{ filterCount }}</b>
          </button>
        </template>
        <div class="panel-title">
          筛选条件
          <el-button
            link
            type="primary"
            size="small"
            :disabled="!filterCount"
            @click="emit('clearFilters')"
            >清空条件</el-button
          >
        </div>
        <div class="conditions">
          <slot />
        </div>
      </el-popover>

      <el-dropdown trigger="click" @command="sort = $event">
        <button class="tool" :class="{ active: sort !== 'default' }" aria-label="排序" title="排序">
          <Sort /><span>排序</span>
        </button>
        <template #dropdown>
          <el-dropdown-menu>
            <el-dropdown-item v-for="option in sorts" :key="option.key" :command="option.key">
              <span class="menu-option"
                >{{ option.label }}<Check v-if="sort === option.key"
              /></span>
            </el-dropdown-item>
          </el-dropdown-menu>
        </template>
      </el-dropdown>
    </div>
    <div class="search-box">
      <el-input
        v-model="query"
        :prefix-icon="Search"
        clearable
        :placeholder="placeholder"
        :aria-label="searchLabel"
        :title="searchLabel"
        @keyup.enter="emit('refresh')"
      />
    </div>
    <button
      class="tool refresh"
      aria-label="刷新"
      title="刷新"
      :disabled="loading"
      @click="emit('refresh')"
    >
      <Refresh :class="{ spinning: loading }" />
    </button>
    <button
      v-if="createLabel"
      class="tool create"
      :aria-label="createLabel"
      :title="createLabel"
      @click="emit('create')"
    >
      <Plus /><span>{{ createLabel }}</span>
    </button>
  </div>
</template>

<script setup lang="ts">
import {
  ColumnsIcon,
  FilterIcon,
  Sort,
  LineHeightIcon,
  Search,
  Refresh,
  Check,
  Plus,
} from "@/icons";
import type { MiraColumnOption } from "@/components/MiraDataTable/useMiraTable";

defineProps<{
  columns: MiraColumnOption[];
  hiddenKeys: string[];
  filterCount: number;
  sorts: { key: string; label: string }[];
  placeholder: string;
  searchLabel: string;
  createLabel?: string;
  loading: boolean;
}>();
const emit = defineEmits<{
  refresh: [];
  clearFilters: [];
  create: [];
  resetColumns: [];
  toggleColumn: [key: string, visible: boolean];
}>();
const query = defineModel<string>("query", { required: true });
const sort = defineModel<string>("sort", { required: true });
const density = defineModel<string>("density", { required: true });
const densities = { compact: "紧凑", normal: "标准", roomy: "宽松" };
</script>

<style scoped lang="scss">
.sheet-toolbar,
.tool-group,
.tool,
.panel-title,
.menu-option {
  display: flex;
  align-items: center;
}
.sheet-toolbar {
  --control: 30px;
  flex: none;
  gap: 8px;
  /* 首个按钮的内边距已让图标与「序号」文字左侧对齐。 */
  padding: 7px 16px 7px 0;
  background: var(--sheet-bar);
  border-bottom: 1px solid var(--grid-line);
  font-size: 13px;
  white-space: nowrap;
}
.tool-group {
  gap: 2px;
  flex: none;
  & + &::before {
    content: "";
    width: 1px;
    height: 16px;
    margin-right: 6px;
    background: var(--grid-line);
  }
}
.tool {
  height: var(--control);
  gap: 5px;
  justify-content: center;
  background: transparent;
  color: color-mix(in srgb, var(--sheet-text) 76%, var(--sheet-muted));
  font-size: 13px;
  border: 0;
  border-radius: 6px;
  padding: 0 8px;
  cursor: pointer;
  svg {
    font-size: 16px;
    flex: none;
  }
  &:hover,
  &[aria-expanded="true"] {
    background: var(--sheet-head);
  }
  &.active {
    color: var(--sheet-blue);
    background: var(--sheet-hover);
  }
  &:focus-visible {
    outline: 2px solid var(--sheet-blue);
  }
  b {
    font-size: 12px;
  }
}
.tool.create {
  background: #245bdb;
  color: white;
  padding-inline: 12px;
  flex: none;
  &:hover {
    background: #1d4fc2;
  }
}
.refresh {
  flex: none;
  width: var(--control);
  padding: 0;
}
.spinning {
  animation: spin 1s linear infinite;
}
@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}
.search-box {
  display: flex;
  align-items: center;
  margin-left: auto;
  width: clamp(160px, 17vw, 246px);
  min-width: 0;
  :deep(.el-input) {
    --el-input-height: var(--control);
    height: var(--control);
    font-size: 13px;
  }
  :deep(.el-input__wrapper) {
    padding-inline: 10px;
    background: var(--sheet-surface);
    box-shadow: 0 0 0 1px var(--sheet-edge) inset;
    border-radius: 6px;
    &.is-focus {
      box-shadow: 0 0 0 1px var(--sheet-blue) inset;
    }
  }
  :deep(.el-input__prefix) {
    color: var(--sheet-muted);
    font-size: 16px;
  }
}
.menu-option,
.panel-title {
  justify-content: space-between;
  gap: 12px;
}
.menu-option {
  min-width: 96px;
  width: 100%;
}
.panel-title {
  font-weight: 600;
  margin-bottom: 10px;
  color: var(--el-text-color-primary);
}
.field-list,
.conditions {
  display: grid;
  max-height: 62vh;
  overflow: auto;
}
.field-list :deep(.el-checkbox) {
  height: 29px;
}
.conditions {
  grid-template-columns: minmax(0, 1fr);
  gap: 10px;
  font-size: 13px;
  :deep(label) {
    display: grid;
    grid-template-columns: 68px minmax(0, 1fr);
    align-items: center;
  }
  :deep(small) {
    font-size: 12px;
    color: var(--el-text-color-secondary);
  }
}
@container sheet (max-width: 760px) {
  .sheet-toolbar {
    --control: 32px;
    gap: 6px;
    padding-right: 10px;
  }
  .tool {
    min-width: var(--control);
    padding-inline: 6px;
  }
  .tool span {
    display: none;
  }
  .tool.create {
    padding: 0;
    width: var(--control);
  }
  .search-box {
    flex: 1;
    max-width: 200px;
  }
}
@container sheet (max-width: 480px) {
  .sheet-toolbar {
    gap: 4px;
    padding-right: 8px;
  }
  .tool-group + .tool-group::before {
    margin-right: 2px;
  }
  .tool {
    position: relative;
  }
  .tool b {
    position: absolute;
    top: 0;
    right: 1px;
    font-size: 10px;
  }
  .search-box :deep(.el-input__wrapper) {
    padding-inline: 6px;
  }
}
@container sheet (max-width: 365px) {
  .sheet-toolbar:has(.create) {
    flex-wrap: wrap;
    .search-box {
      order: 1;
      min-width: 100%;
      max-width: none;
      padding-left: 8px;
    }
    .refresh {
      margin-left: auto;
    }
  }
}
</style>

<style lang="scss" src="./sheet.scss"></style>
