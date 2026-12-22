<template>
  <footer class="sheet-footer">
    <div class="meta">
      <span role="status">{{ total }} 条记录</span>
      <span v-if="hint" class="hint">{{ hint }}</span>
      <el-popover
        v-if="notice"
        placement="top-start"
        trigger="click"
        width="min(340px, calc(100vw - 24px))"
      >
        <template #reference>
          <button class="help" title="操作说明" aria-label="操作说明"><InfoFilled /></button>
        </template>
        {{ notice }}
      </el-popover>
    </div>
    <el-pagination
      v-model:current-page="page"
      v-model:page-size="size"
      :total="total"
      :page-sizes="[10, 20, 50, 100]"
      :pager-count="5"
      :disabled="!total"
      size="small"
      layout="sizes, prev, pager, next"
    />
  </footer>
</template>

<script setup lang="ts">
import { InfoFilled } from "@/icons";

defineProps<{ total: number; hint?: string; notice?: string }>();
const page = defineModel<number>("page", { required: true });
const size = defineModel<number>("size", { required: true });
</script>

<style scoped lang="scss">
.sheet-footer,
.meta {
  display: flex;
  align-items: center;
  gap: 7px;
}
.sheet-footer {
  flex-wrap: wrap;
}
.hint {
  border-left: 1px solid var(--grid-line);
  padding-left: 10px;
  margin-left: 3px;
}
.help {
  color: inherit;
  display: grid;
  place-items: center;
  width: 24px;
  height: 24px;
  font-size: 16px;
  padding: 0;
  background: transparent;
  border: 0;
  cursor: pointer;
  &:hover {
    color: var(--sheet-blue);
  }
}
@container sheet (max-width: 650px) {
  .hint {
    display: none;
  }
}
.sheet-footer {
  justify-content: space-between;
  padding: 8px 16px;
  background: var(--sheet-bar);
  border-top: 1px solid var(--sheet-edge);
  font-size: 13px;
  color: var(--sheet-muted);
  flex: none;
  :deep(.el-pagination) {
    --el-color-primary: var(--sheet-blue);
    --el-pagination-bg-color: transparent;
    --el-pagination-button-disabled-bg-color: transparent;
    .el-select__wrapper {
      background: transparent;
      box-shadow: none;
    }
    .el-pager li.is-active {
      border-radius: 4px;
      background: var(--sheet-hover);
    }
  }
}
@container sheet (max-width: 480px) {
  .sheet-footer {
    padding-inline: 8px;
  }
  .sheet-footer :deep(.el-pagination__sizes) {
    display: none;
  }
}
</style>
