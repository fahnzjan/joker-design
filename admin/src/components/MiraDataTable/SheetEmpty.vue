<template>
  <div class="empty-sheet">
    <span v-if="loading" role="status">加载中…</span>
    <button v-else-if="error" type="button" class="empty-action" @click="emit('refresh')">
      重新加载
    </button>
    <MiraEmptyState v-else-if="filtered" variant="search" title="没有符合条件的记录">
      <button type="button" class="empty-action" @click="emit('reset')">清空搜索与筛选</button>
    </MiraEmptyState>
    <MiraEmptyState
      v-else
      :variant="variant"
      :title="title"
      :class="{ 'preset-empty': variant === 'presets' }"
    >
      <template v-if="createLabel" #default>
        <button type="button" class="empty-action" @click="emit('create')">
          <Plus />{{ createLabel }}
        </button>
      </template>
    </MiraEmptyState>
  </div>
</template>

<script setup lang="ts">
import MiraEmptyState from "@/components/MiraEmptyState/index.vue";
import { Plus } from "@/icons";

defineProps<{
  variant: "presets" | "tokens" | "users" | "generations";
  title: string;
  createLabel?: string;
  loading: boolean;
  error: string;
  filtered: boolean;
}>();
const emit = defineEmits<{ refresh: []; reset: []; create: [] }>();
</script>

<style scoped lang="scss">
.empty-sheet {
  position: sticky;
  left: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: calc(100% - var(--sheet-head-height));
  color: var(--sheet-muted);
  --el-color-primary: var(--sheet-blue);
  --el-text-color-primary: var(--sheet-text);
  --el-bg-color: color-mix(in srgb, var(--sheet-bar) 60%, var(--sheet-head));

  .empty-action {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    padding: 0 12px;
    min-height: 34px;
    border-radius: 6px;
    font-size: 13px;
    color: var(--sheet-blue);
    background: var(--sheet-hover);
    svg {
      font-size: 16px;
    }
    &:hover {
      background: color-mix(in srgb, var(--sheet-blue) 16%, var(--sheet-surface));
    }
  }

  :deep(.mira-empty-state) {
    min-height: 0;
    padding: 16px;
  }
  .preset-empty {
    min-width: 0;
    :deep(.mira-empty-art) {
      max-width: 100%;
      margin-bottom: 12px;
    }
    :deep(.mira-empty-title) {
      font-size: 16px;
      font-weight: 500;
    }
    :deep(.mira-empty-actions) {
      margin-top: 8px;
    }

    .empty-action {
      background: transparent;
      @media (hover: hover) and (pointer: fine) {
        &:hover {
          background: var(--sheet-hover);
        }
      }
    }
  }
  @media (max-width: 766px) {
    :deep(.mira-empty-art svg) {
      width: 124px;
      height: auto;
    }
    .empty-action {
      min-height: 40px;
    }
  }
  @media (max-height: 480px) {
    :deep(.mira-empty-art svg) {
      width: 96px;
      height: auto;
    }
  }
}
</style>
