<template>
  <el-container class="layout-container">
    <el-header class="layout-header flex flex-items-center flex-justify-between">
      <div class="layout-mobile-header-brand flex flex-items-center">
        <div v-show="showLogo" class="flex flex-items-center" @click="handleOpenMobileMenu">
          <el-image :src="logoUrl" fit="cover" class="layout-mobile-header-logo-img">
            <template #error>
              <el-icon class="layout-mobile-header-logo-img text-[--el-color-primary]" :size="32">
                <CircleCloseFilled />
              </el-icon>
            </template>
          </el-image>
        </div>
        <div class="layout-mobile-header-menu-group flex flex-items-center">
          <span class="layout-mobile-header-divider" aria-hidden="true" />
          <button
            type="button"
            :aria-label="$t('header.navigation')"
            class="layout-mobile-menu-trigger hover:bg-[--el-header-icon-hover-bg-color] w-36px h-36px rounded-md flex flex-justify-center flex-items-center"
            @click="handleOpenMobileMenu"
          >
            <KoiSvgIcon name="koi-align-left" width="19" height="19" />
          </button>
        </div>
      </div>
      <div class="layout-mobile-header-actions header-tools">
        <SearchMenu />
        <Dark toolbar />
        <span class="header-tools-divider" aria-hidden="true" />
        <User></User>
      </div>
    </el-header>
    <!-- 路由页面 -->
    <Main></Main>
  </el-container>

  <!-- 左侧抽屉菜单 -->
  <el-drawer
    v-model="mobileDrawerVisible"
    class="layout-mobile-drawer"
    direction="ltr"
    size="88vw"
    :with-header="false"
    :close-on-click-modal="true"
  >
    <div class="mobile-drawer-inner">
      <div class="mobile-drawer-logo">
        <Logo layout="mobile"></Logo>
      </div>
      <div class="mobile-drawer-menu-scroller" data-sidebar-scroll>
        <SidebarNav :menus="authStore.showMenuList" @navigate="mobileDrawerVisible = false" />
      </div>
    </div>
  </el-drawer>
</template>

<script setup lang="ts">
import settings from "@/settings.ts";
import logoUrl from "@/assets/images/logo/admin-logo.svg";
import { CircleCloseFilled } from "@/icons";
import "@/layouts/components/Header/components/toolbar.scss";
import User from "@/layouts/components/Header/components/User.vue";
import Dark from "@/layouts/components/Header/components/Dark.vue";
import Logo from "@/layouts/components/Logo/index.vue";
import SidebarNav from "@/layouts/components/Menu/SidebarNav.vue";
import SearchMenu from "@/layouts/components/Header/components/SearchMenu.vue";
import Main from "@/layouts/components/Main/index.vue";
import { ref, watch } from "vue";
import { useRoute } from "vue-router";
import useAuthStore from "@/stores/modules/auth.ts";

const route = useRoute();
const authStore = useAuthStore();

const mobileDrawerVisible = ref(false);
const showLogo = settings.logoShow;

const handleOpenMobileMenu = () => {
  mobileDrawerVisible.value = true;
};

/** 路由切换后收起抽屉，避免遮挡新页面 */
watch(
  () => route.fullPath,
  () => {
    mobileDrawerVisible.value = false;
  },
);
</script>

<style lang="scss" scoped>
.mobile-drawer-inner {
  --sidebar-row-height: 44px;
  display: flex;
  flex-direction: column;
  box-sizing: border-box;
  height: 100%;
  min-height: 0;
  width: 100%;
  min-width: 0;
  padding-inline: clamp(12px, 4vw, 16px);
  padding-bottom: env(safe-area-inset-bottom, 0px);
  background-color: var(--el-menu-bg-color);
}

.mobile-drawer-logo {
  flex-shrink: 0;
  box-sizing: border-box;
  margin-bottom: 8px;

  :deep(.koi-logo) {
    padding-inline: 0;
  }
}

.mobile-drawer-menu-scroller {
  flex: 1;
  min-width: 0;
  min-height: 0;
  width: 100%;
  overflow-x: hidden;
  overflow-y: auto;
  overscroll-behavior: contain;
  -ms-scroll-chaining: none;
}

.layout-mobile-header-brand {
  gap: 10px;
  min-width: 0;
}

.layout-mobile-header-menu-group {
  gap: 4px;
}

.layout-mobile-header-actions {
  --tool-size: 40px;
  --tool-gap: 4px;
}

.layout-mobile-menu-trigger {
  background: transparent;
  color: inherit;
  border: 0;
  flex-shrink: 0;
  cursor: pointer;
  transition: background-color 0.2s ease;
}

.layout-mobile-header-divider {
  flex-shrink: 0;
  width: 1px;
  height: 18px;
  background-color: var(--el-border-color);
}

.layout-mobile-header-logo-img {
  width: 32px;
  height: 32px;
  display: block;
}

.layout-container {
  width: 100vw;
  height: 100vh;
  .layout-header {
    height: $aside-header-height;
    overflow: hidden;
    background-color: var(--el-header-bg-color);
  }
}
</style>

<!-- 抽屉 teleport 到 body，scoped 无法命中；且 .layout-mobile-drawer 与 .el-drawer 在同一节点，不能用后代选择器 -->
<style lang="scss">
.layout-mobile-drawer.el-drawer {
  --el-drawer-padding-primary: 0px;
  max-width: 304px;
}

.layout-mobile-drawer.el-drawer .el-drawer__body {
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  margin: 0 !important;
  padding: 0 0 6px !important;
  overflow: hidden;
}
</style>
