<template>
  <el-tooltip :content="$t('header.refreshCache')" :trigger-keys="[]">
    <button
      type="button"
      class="header-tool"
      :aria-label="$t('header.refreshCache')"
      @click="handleRefresh"
    >
      <KoiGlobalIcon name="koi-refresh-arrow" />
    </button>
  </el-tooltip>
</template>

<script setup lang="ts">
import { koiSessionStorage } from "@/utils/storage.ts";
import useGlobalStore from "@/stores/modules/global.ts";

const globalStore = useGlobalStore();
/** 刷新路由 */
const handleRefresh = () => {
  // 清除 sessionStorage
  koiSessionStorage.clear();
  // 清除 global store 数据[重置为初始状态]
  globalStore.$reset();
  window.location.reload();
};
</script>

<style lang="scss" scoped></style>
