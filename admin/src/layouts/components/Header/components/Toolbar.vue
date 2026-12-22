<template>
  <div class="header-right header-tools" ref="toolbarRef">
    <SearchMenu v-if="layout === 'horizontal'" />
    <div class="toolbar-extra" :inert="!expanded">
      <Refresh />
    </div>
    <Dark toolbar />
    <div class="toolbar-extra" :inert="!expanded">
      <Language toolbar />
    </div>
    <FullScreen />
    <ThemeSetting />
    <span class="header-tools-divider" aria-hidden="true"></span>
    <User />

    <el-tooltip
      :content="expanded ? t('header.collapseToolbar') : t('header.expandToolbar')"
      :show-after="1500"
      :trigger-keys="[]"
      placement="bottom"
    >
      <button
        type="button"
        class="header-tool toolbar-toggle"
        :aria-expanded="expanded"
        :aria-label="expanded ? t('header.collapseToolbar') : t('header.expandToolbar')"
        @click="expanded = !expanded"
      >
        <DArrowRight />
      </button>
    </el-tooltip>
  </div>
</template>

<script setup lang="ts">
import { ref } from "vue";
import { useEventListener, useResizeObserver } from "@vueuse/core";
import { storeToRefs } from "pinia";
import useGlobalStore from "@/stores/modules/global.ts";
import "./toolbar.scss";
import { DArrowRight } from "@/icons";
import { useI18n } from "vue-i18n";
import User from "@/layouts/components/Header/components/User.vue";
import FullScreen from "@/layouts/components/Header/components/FullScreen.vue";
import Dark from "@/layouts/components/Header/components/Dark.vue";
import ThemeSetting from "@/layouts/components/Header/components/ThemeSetting.vue";
import Refresh from "@/layouts/components/Header/components/Refresh.vue";
import Language from "@/layouts/components/Header/components/Language.vue";
import SearchMenu from "@/layouts/components/Header/components/SearchMenu.vue";

const emit = defineEmits(["widthChange"]);

const { t } = useI18n();
const { layout } = storeToRefs(useGlobalStore());

const expanded = ref(window.innerWidth >= 1200);
const toolbarRef = ref<HTMLElement>();

useEventListener(window, "resize", () => {
  expanded.value = window.innerWidth >= 1200;
});

// 混合布局按工具区实际宽度预留空间，收放时与工具区同步。
useResizeObserver(toolbarRef, ([entry]) => {
  emit("widthChange", entry.target.clientWidth);
});
</script>

<style lang="scss" scoped>
.toolbar-extra {
  display: flex;
  flex: none;
  justify-content: center;
  width: var(--tool-size);
  overflow: clip;
  overflow-clip-margin: 3px;

  &[inert] {
    width: 0;
    margin-right: calc(-1 * var(--tool-gap));
    opacity: 0;
  }
}

.toolbar-toggle[aria-expanded="false"] svg {
  transform: rotate(180deg);
}

@media (prefers-reduced-motion: no-preference) {
  .header-right {
    --toolbar-motion: 220ms cubic-bezier(0.25, 0.8, 0.25, 1);
  }

  .toolbar-extra {
    transition:
      width var(--toolbar-motion),
      margin-right var(--toolbar-motion),
      opacity 140ms ease-out 50ms;

    &[inert] {
      transition-delay: 0s;
      transition-duration: 220ms, 220ms, 100ms;
    }
  }

  .toolbar-toggle svg {
    transition: transform var(--toolbar-motion);
  }
}
</style>
