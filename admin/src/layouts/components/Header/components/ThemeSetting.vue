<template>
  <el-tooltip :content="$t('header.settings')" :trigger-keys="[]">
    <button
      type="button"
      class="header-tool"
      :aria-label="$t('header.settings')"
      @click="handleThemeDialog"
    >
      <KoiGlobalIcon name="koi-setting" />
    </button>
  </el-tooltip>
</template>

<script setup lang="ts">
import mittBus from "@/utils/mittBus.ts";

/** 打开主题配置 */
const handleThemeDialog = () => {
  mittBus.emit("handleThemeConfig");
};
</script>

<style lang="scss" scoped></style>
