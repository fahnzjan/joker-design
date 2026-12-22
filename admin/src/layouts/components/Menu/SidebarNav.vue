<script setup lang="ts">
import { computed, nextTick, ref, watch } from "vue";
import { useRoute } from "vue-router";
import { useI18n } from "vue-i18n";
import KoiSvgIcon from "@/components/KoiSvgIcon/Index.vue";
import { getMenuLanguage } from "@/utils";
import type { SidebarPage } from "./sidebar";

const props = defineProps<{ menus: SidebarPage[]; collapsed?: boolean }>();
const emit = defineEmits<{ navigate: [] }>();
const route = useRoute();
const { t } = useI18n();
const nav = ref<HTMLElement>();
const activePath = computed(() => route.meta.activeMenu || route.path);

// 仅在侧栏补齐页面图标，保留页签和搜索使用的原始路由信息。
const pageIcons: Record<string, string> = {
  "/mira/generations": "GenerationHistory",
  "/mira/presets": "PromptPresets",
  "/mira/tokens": "Key",
  "/mira/users": "Users",
};

function pageLink(page: SidebarPage) {
  const url = page.meta.linkUrl;
  return {
    path: page.path,
    title: getMenuLanguage(page.meta.title),
    icon: page.meta.icon || pageIcons[page.path] || "Document",
    link:
      url && /^https?:\/\//i.test(url)
        ? { href: url, target: "_blank", rel: "noopener" }
        : { to: page.path },
  };
}

const groups = computed(() => {
  type Group = { key: string; title: string; pages: ReturnType<typeof pageLink>[] };
  const result: Group[] = [];
  let standalone: Group | undefined;
  for (const menu of props.menus) {
    if (menu.children) {
      standalone = undefined;
      if (menu.children.length) {
        result.push({
          key: menu.path,
          title: getMenuLanguage(menu.meta.title),
          pages: menu.children.map(pageLink),
        });
      }
    } else {
      if (!standalone) {
        standalone = { key: menu.path, title: "", pages: [] };
        result.push(standalone);
      }
      standalone.pages.push(pageLink(menu));
    }
  }
  return result;
});

function revealCurrentPage() {
  const row = nav.value?.querySelector<HTMLElement>('[aria-current="page"]');
  const scroller = row?.closest<HTMLElement>("[data-sidebar-scroll]");
  if (!row || !scroller) return;
  const bounds = scroller.getBoundingClientRect();
  const rect = row.getBoundingClientRect();
  if (rect.top < bounds.top) scroller.scrollTop += rect.top - bounds.top;
  else if (rect.bottom > bounds.bottom) scroller.scrollTop += rect.bottom - bounds.bottom;
}

watch([activePath, groups], () => nextTick(revealCurrentPage), { immediate: true });
</script>

<template>
  <nav
    ref="nav"
    class="sidebar-nav"
    :class="{ compact: collapsed }"
    :aria-label="t('header.navigation')"
  >
    <div
      v-for="group in groups"
      :key="group.key"
      class="sidebar-group"
      role="group"
      :aria-label="group.title || t('header.navigation')"
    >
      <div v-if="group.title" class="group-caption" aria-hidden="true">
        <span class="sidebar-label">{{ group.title }}</span>
      </div>
      <el-tooltip
        v-for="page in group.pages"
        :key="page.path"
        :disabled="!collapsed"
        placement="right"
        :content="page.title"
      >
        <component
          :is="page.link.href ? 'a' : 'router-link'"
          v-bind="page.link"
          class="sidebar-menu-item"
          :aria-label="page.title"
          :aria-current="activePath === page.path ? 'page' : undefined"
          @click="emit('navigate')"
        >
          <KoiSvgIcon :name="page.icon" :width="18" :height="18" aria-hidden="true" />
          <span class="sidebar-label">{{ page.title }}</span>
        </component>
      </el-tooltip>
    </div>
  </nav>
</template>

<style scoped>
.sidebar-nav,
.sidebar-group {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  align-content: start;
  gap: 2px;
}
.sidebar-nav {
  gap: 14px;
}
.group-caption {
  display: flex;
  align-items: center;
  height: 26px;
  padding-inline: 11px;
  overflow: hidden;
  color: color-mix(in srgb, var(--el-menu-text-color) 65%, var(--el-menu-bg-color));
  font-size: 12px;
  font-weight: 500;
  letter-spacing: 0.04em;
}
.sidebar-menu-item {
  position: relative;
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  height: var(--sidebar-row-height, 42px);
  box-sizing: border-box;
  padding: 0 11px;
  overflow: hidden;
  border-radius: 8px;
  color: var(--el-menu-text-color);
  text-decoration: none;
  font-size: 14px;
  font-weight: 500;
  outline-offset: -2px;
  transition:
    color 140ms ease-out,
    background-color 140ms ease-out;
}
.sidebar-menu-item > svg {
  flex: none;
}
.sidebar-label {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  transition: opacity var(--label-fade, 0s);
}
.sidebar-menu-item:focus-visible {
  outline: 2px solid var(--el-color-primary);
}
.sidebar-menu-item[aria-current="page"] {
  font-weight: 600;
  color: var(--el-color-primary);
  background: color-mix(in srgb, var(--el-color-primary) 10%, transparent);
}
@media (hover: hover) and (pointer: fine) {
  .sidebar-menu-item:not([aria-current]):hover {
    background-color: color-mix(in srgb, var(--el-menu-text-color) 4%, transparent);
  }
}
.compact .sidebar-label {
  opacity: 0;
}
@media (prefers-reduced-motion: reduce) {
  .sidebar-nav * {
    transition: none !important;
  }
}
</style>
