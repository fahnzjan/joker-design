<script setup lang="ts">
import { computed } from "vue";
import { useI18n } from "vue-i18n";
import useGlobalStore from "@/stores/modules/global";
import useAuthStore from "@/stores/modules/auth";
import { ArrowLeft, Search } from "@/icons";
import { HOME_URL } from "@/config";
import logo from "@/assets/images/logo/admin-logo.svg";
import SidebarNav from "./SidebarNav.vue";
import SearchMenu from "../Header/components/SearchMenu.vue";
import type { SidebarPage } from "./sidebar";

defineProps<{ section?: SidebarPage[] }>();
const theme = useGlobalStore();
const auth = useAuthStore();
const { t } = useI18n();
const collapsed = computed(() => theme.isCollapse);
const toggleLabel = computed(() =>
  t(collapsed.value ? "header.expandSidebar" : "header.collapseSidebar"),
);
const modifier = /Mac/.test(navigator.platform) ? "⌘" : "Ctrl";
</script>

<template>
  <aside
    class="desktop-sidebar"
    :data-collapsed="collapsed"
    :style="{ '--menu-width': theme.menuWidth + 'px' }"
  >
    <div class="sidebar-tools">
      <div class="sidebar-brand-row">
        <RouterLink class="brand-link" :to="HOME_URL" :aria-label="t('project.title')">
          <img :src="logo" alt="" width="28" height="28" />
          <span class="sidebar-label">{{ t("project.title") }}</span>
        </RouterLink>
        <el-tooltip placement="right" :content="toggleLabel" :show-after="350">
          <button
            class="sidebar-toggle"
            type="button"
            :aria-label="toggleLabel"
            :aria-expanded="!collapsed"
            @click="theme.setCollapse(!collapsed)"
          >
            <ArrowLeft :size="16" />
          </button>
        </el-tooltip>
      </div>
      <SearchMenu v-slot="{ open }">
        <el-tooltip :disabled="!collapsed" placement="right" :content="t('header.searchMenu')">
          <button
            class="sidebar-search"
            type="button"
            :aria-label="t('header.searchMenu')"
            @click="open"
          >
            <Search :size="18" />
            <span class="sidebar-label">{{ t("header.searchMenu") }}</span>
            <span class="sidebar-label keys" aria-hidden="true"
              ><kbd>{{ modifier }}</kbd><kbd>K</kbd></span
            >
          </button>
        </el-tooltip>
      </SearchMenu>
    </div>
    <div data-sidebar-scroll>
      <SidebarNav :menus="section ?? auth.showMenuList" :collapsed="collapsed" />
    </div>
  </aside>
</template>

<style scoped lang="scss">
.desktop-sidebar {
  // 两种宽度共用同一条图标中轴。收起先隐去文字，展开先给文字留足空间。
  --sidebar-inset: 12px;
  --rail-width: 64px;
  --slide: 270ms cubic-bezier(0.4, 0, 0.2, 1);
  --label-fade: 145ms ease-out 165ms;
  --muted: color-mix(in srgb, var(--el-menu-text-color) 66%, var(--el-menu-bg-color));
  --line: var(--el-aside-border-right-color);
  display: flex;
  box-sizing: border-box;
  flex: none;
  flex-direction: column;
  width: var(--menu-width, 232px);
  min-height: 0;
  overflow: visible;
  border-right: 1px solid var(--line);
  background: var(--el-menu-bg-color);
  color: var(--el-menu-text-color);
  transition: width var(--slide);
}
.sidebar-tools {
  position: relative;
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 12px;
  flex: none;
  padding: 12px 0 6px;
}
.sidebar-brand-row {
  position: relative;
  height: 32px;
}
.brand-link,
.sidebar-toggle,
.sidebar-search {
  display: flex;
  align-items: center;
  height: 32px;
  overflow: hidden;
  white-space: nowrap;
  border-radius: 8px;
  outline-offset: -2px;
}
.brand-link {
  position: absolute;
  inset: 0 14px 0 18px;
  gap: 6px;
  color: var(--el-aside-logo-text-color);
  text-decoration: none;
  font-size: 16px;
  font-weight: 600;
  letter-spacing: -0.025em;
}
.brand-link img,
.sidebar-search svg {
  flex: none;
}
.sidebar-toggle,
.sidebar-search {
  cursor: pointer;
  border: 0;
  color: var(--muted);
  background: transparent;
}
.sidebar-toggle {
  position: absolute;
  z-index: 5;
  right: -0.5px;
  top: 50%;
  transform: translate(50%, -50%);
  width: 24px;
  height: 24px;
  padding: 0;
  justify-content: center;
  border: 1px solid var(--line);
  border-radius: 50%;
  background: var(--el-menu-bg-color);
  box-shadow: 0 1px 4px rgb(0 0 0 / 6%);
  transition:
    color 140ms,
    border-color 140ms,
    background-color 140ms;
}
.sidebar-toggle:hover,
.sidebar-toggle:focus-visible {
  color: var(--el-color-primary);
  border-color: currentColor;
  background: color-mix(in srgb, currentColor 8%, var(--el-menu-bg-color));
}
.sidebar-toggle:focus-visible {
  outline: 2px solid var(--el-color-primary);
  outline-offset: 2px;
}
.sidebar-search {
  margin-inline: var(--sidebar-inset);
  min-width: 0;
  height: 36px;
  gap: 10px;
  transition:
    background-color 140ms,
    border-color 140ms,
    color 140ms;
  padding: 0 10px;
  border: 1px solid var(--line);
  background: color-mix(in srgb, currentColor 4%, transparent);
  text-align: left;
  font-size: 13px;
}
.sidebar-toggle svg {
  transition: transform var(--slide);
}
.sidebar-label {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  transition: opacity var(--label-fade);
}
.keys {
  display: flex;
  flex: none;
  gap: 2px;
  margin-left: auto;
}
kbd {
  border: 1px solid var(--line);
  border-radius: 4px;
  padding: 0 5px;
  background: var(--el-menu-bg-color);
  line-height: 18px;
  font-size: 12px;
}
.brand-link:focus-visible,
.sidebar-search:focus-visible {
  outline: 2px solid var(--el-color-primary);
}
@media (hover: hover) and (pointer: fine) {
  .desktop-sidebar .sidebar-search:hover {
    color: var(--el-menu-text-color);
    background: var(--el-menu-hover-bg-color);
  }
}
[data-sidebar-scroll] {
  min-height: 0;
  flex: 1;
  overflow: hidden auto;
  overscroll-behavior: contain;
  padding: 6px var(--sidebar-inset) 16px;
  scrollbar-width: none;
}
[data-collapsed="true"] {
  --label-fade: 110ms ease-in;
  width: calc(var(--rail-width) + 1px);
  transition-delay: 110ms;
  .sidebar-toggle svg {
    transform: rotate(180deg);
  }
  .sidebar-label {
    opacity: 0;
  }
  .sidebar-search {
    border-color: transparent;
    color: var(--el-menu-text-color);
    background: transparent;
  }
}
@media (prefers-reduced-motion: reduce) {
  .desktop-sidebar,
  .desktop-sidebar * {
    transition: none !important;
  }
}
</style>
