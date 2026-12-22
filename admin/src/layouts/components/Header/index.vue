<template>
  <div class="header-box">
    <div id="layout-header-tabs" class="header-tabs"></div>
    <Toolbar />
  </div>
</template>

<script setup lang="ts">
import Toolbar from "@/layouts/components/Header/components/Toolbar.vue";
</script>

<style lang="scss" scoped>
.header-box {
  display: flex;
  align-items: center;
  gap: 12px;
  min-width: 0;
  height: $aside-header-height;

  .header-tabs {
    flex: 1;
    min-width: 0;
    margin-left: -$layout-header-padding-x;

    &:has(.layout-tabs--google) {
      align-self: flex-end;
    }
  }

  :deep(.header-right) {
    flex: none;
    height: 40px;
  }
}

.header-tabs :deep(.layout-tabs-bar) {
  border-top: 0;
}

:global(html.header-inverted:not(.dark) #layout-header-tabs) {
  --el-text-color-primary: var(--el-header-text-color);
  --el-text-color-regular: var(--el-header-text-regular-color);
  --el-text-color-secondary: var(--el-header-text-regular-color);
  --el-bg-color: var(--el-header-bg-color);
  --el-border-color: var(--el-header-toolbar-border-color);
  --el-border-color-light: var(--el-header-toolbar-border-color);
  --el-fill-color-light: var(--el-header-icon-hover-bg-color);
  --el-color-primary-light-9: var(--el-header-toolbar-collapse-bg-color);
}
</style>
