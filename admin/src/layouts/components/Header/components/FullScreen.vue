<template>
  <el-tooltip
    :content="globalStore.isFullScreen ? $t('header.exitFullScreen') : $t('header.fullScreen')"
    :trigger-keys="[]"
  >
    <button
      type="button"
      class="header-tool"
      :aria-label="globalStore.isFullScreen ? $t('header.exitFullScreen') : $t('header.fullScreen')"
      @click="toggle"
    >
      <KoiGlobalIcon :name="globalStore.isFullScreen ? 'koi-fullscreen-exit' : 'koi-maximize'" />
    </button>
  </el-tooltip>
</template>

<script setup lang="ts">
import { useFullscreen } from "@vueuse/core";
import { watch } from "vue";
import useGlobalStore from "@/stores/modules/global.ts";

const globalStore = useGlobalStore();
// @vueuse/core 处理是否全屏
const { isFullscreen, toggle } = useFullscreen();

watch(isFullscreen, () => {
  if (isFullscreen.value) {
    globalStore.setGlobalState("isFullScreen", true);
  } else {
    globalStore.setGlobalState("isFullScreen", false);
  }
});
</script>

<style lang="scss" scoped></style>
