<script setup lang="ts">
import { computed, ref, watch, nextTick, useId } from "vue";
import { useRoute, useRouter } from "vue-router";
import { useI18n } from "vue-i18n";
import { useEventListener } from "@vueuse/core";
import type { SidebarPage } from "../../Menu/sidebar";
import { Bottom, Close, EnterKey, Search, Top } from "@/icons";
import useAuthStore from "@/stores/modules/auth";
import useTabsStore from "@/stores/modules/tabs";
import { getMenuLanguage } from "@/utils";

const auth = useAuthStore();
const tabs = useTabsStore();
const router = useRouter();
const route = useRoute();
const { t } = useI18n();
const visible = ref(false);
const query = ref("");
const cursor = ref(0);
const input = ref<HTMLInputElement>();
const list = ref<HTMLElement>();
const id = useId();
const pages = computed(() =>
  (auth.showMenuList as SidebarPage[]).flatMap((group) => {
    const section = group.children?.length ? getMenuLanguage(group.meta.title) : "";
    return (group.children?.length ? group.children : [group]).map((page) => ({
      path: page.path,
      title: getMenuLanguage(page.meta.title),
      section,
      link: page.meta.linkUrl || "",
    }));
  }),
);
const keyword = computed(() => query.value.trim().toLowerCase());
const results = computed(() => {
  if (keyword.value) {
    return pages.value.filter((page) =>
      [page.title, page.section, page.path].some((value) =>
        value.toLowerCase().includes(keyword.value),
      ),
    );
  }
  // 已打开的页签仍需匹配当前权限，切换时保留原有查询参数。
  const allowed = new Map(pages.value.map((page) => [page.path, page]));
  return tabs.getTabs.flatMap((tab) => {
    const path: string = tab?.path;
    if (typeof path !== "string") return [];
    const page = allowed.get(path.split(/[?#]/)[0]);
    return page ? [{ ...page, path }] : [];
  });
});
const activePath = computed(() =>
  keyword.value ? route.meta.activeMenu || route.path : route.fullPath,
);
function open() {
  query.value = "";
  cursor.value = 0;
  visible.value = true;
}
function focusSearch() {
  // 等弹窗完成默认聚焦，再将键盘输入交给搜索框。
  requestAnimationFrame(() => {
    if (visible.value) input.value?.focus();
  });
}
function move(delta: number) {
  const count = results.value.length;
  if (!count) return;
  cursor.value = (cursor.value + delta + count) % count;
  nextTick(() =>
    list.value
      ?.querySelector('[aria-selected="true"]')
      ?.scrollIntoView({ block: "nearest", inline: "nearest" }),
  );
}
function onKeydown(event: KeyboardEvent) {
  if (event.isComposing) return;
  if (event.key === "Enter") select(cursor.value);
  const horizontal = !query.value && (event.key === "ArrowLeft" || event.key === "ArrowRight");
  if (horizontal || event.key === "ArrowUp" || event.key === "ArrowDown") {
    event.preventDefault();
    move(event.key === "ArrowUp" || event.key === "ArrowLeft" ? -1 : 1);
  }
}
function select(index: number) {
  const page = results.value[index];
  if (!page) return;
  visible.value = false;
  if (/^https?:\/\//i.test(page.link)) window.open(page.link, "_blank", "noopener");
  else router.push(page.path);
}
watch(results, () => {
  cursor.value = 0;
  list.value?.scrollTo(0, 0);
});
useEventListener(window, "keydown", (event) => {
  if (!event.isComposing && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
    event.preventDefault();
    if (visible.value) visible.value = false;
    else open();
  }
});
</script>

<template>
  <slot :open="open">
    <button type="button" class="header-tool" :aria-label="t('header.searchMenu')" @click="open">
      <Search :size="18" />
    </button>
  </slot>
  <el-dialog
    v-model="visible"
    append-to-body
    destroy-on-close
    :show-close="false"
    :title="t('header.searchMenu')"
    width="min(540px, calc(100vw - 24px))"
    top="min(12vh, 112px)"
    class="page-search-dialog"
    @open-auto-focus="focusSearch"
  >
    <div class="query">
      <Search :size="20" />
      <input
        ref="input"
        v-model="query"
        :placeholder="t('header.menuSearch')"
        :aria-label="t('header.searchMenu')"
        role="combobox"
        :aria-expanded="!!results.length"
        :aria-controls="id"
        aria-autocomplete="list"
        autocomplete="off"
        enterkeyhint="go"
        spellcheck="false"
        :aria-activedescendant="results.length ? id + '-' + cursor : undefined"
        @keydown="onKeydown"
      />
      <button
        type="button"
        class="close-search"
        :aria-label="t('header.searchMenuEsc')"
        @click="visible = false"
      >
        <Close :size="17" />
      </button>
    </div>
    <div
      v-show="results.length"
      :id="id"
      ref="list"
      role="listbox"
      :aria-label="t(keyword ? 'header.searchMenu' : 'header.searchMenuTabs')"
      :aria-orientation="keyword ? 'vertical' : 'horizontal'"
      class="results"
      :class="{ quick: !keyword }"
    >
      <span v-if="!keyword" class="tabs-label" aria-hidden="true">{{
        t("header.searchMenuTabs")
      }}</span>
      <button
        v-for="(page, index) in results"
        :key="page.path"
        :id="id + '-' + index"
        type="button"
        role="option"
        tabindex="-1"
        :aria-selected="index === cursor"
        :aria-current="page.path === activePath ? 'page' : undefined"
        @pointermove="$event.pointerType === 'mouse' && (cursor = index)"
        @click="select(index)"
      >
        <span class="page-title">{{ page.title }}</span>
        <span v-if="keyword && page.path === activePath" class="current">{{
          t("header.searchMenuCurrent")
        }}</span>
        <span v-if="keyword && page.path.toLowerCase().includes(keyword)" class="path">{{
          page.path
        }}</span>
        <EnterKey v-if="keyword && index === cursor" class="enter" :size="17" />
      </button>
    </div>
    <p v-if="keyword && !results.length" class="no-results" role="status">
      {{ t("header.searchMenuEmpty") }}
    </p>
    <div v-if="keyword && results.length" class="shortcuts" aria-hidden="true">
      <span
        ><kbd><Top /></kbd><kbd><Bottom /></kbd>{{ t("header.searchMenuSelect") }}</span
      >
      <span
        ><kbd><EnterKey /></kbd>{{ t("header.searchMenuEnter") }}</span
      >
      <span><kbd>Esc</kbd>{{ t("header.searchMenuEsc") }}</span>
    </div>
  </el-dialog>
</template>

<style scoped>
:global(.el-dialog.page-search-dialog) {
  --palette-muted: color-mix(
    in srgb,
    var(--el-text-color-regular) 65%,
    var(--el-text-color-secondary)
  );
  padding: 0;
  overflow: hidden;
  border: 1px solid var(--el-border-color-light);
  border-radius: 16px;
  box-shadow:
    0 20px 64px rgb(0 0 0 / 20%),
    0 4px 16px rgb(0 0 0 / 8%);
}
:global(.page-search-dialog .el-dialog__header) {
  display: none;
}
:global(.page-search-dialog .el-dialog__body) {
  padding: 0;
}
.close-search,
.results button {
  cursor: pointer;
  background: transparent;
  border: 0;
  color: inherit;
  border-radius: 8px;
}
.close-search,
kbd {
  display: grid;
  place-items: center;
  flex: none;
}
.query,
.quick,
.results button,
.shortcuts,
.shortcuts span {
  display: flex;
  align-items: center;
}
.query {
  gap: 10px;
  padding: 10px 12px 10px 18px;
  border-bottom: 1px solid var(--el-border-color-lighter);
  color: var(--palette-muted);
}
.query:focus-within > svg {
  color: var(--el-color-primary);
}
.query input {
  flex: 1;
  min-width: 0;
  height: 36px;
  padding: 0;
  border: none;
  background: transparent;
  outline: none;
  color: var(--el-text-color-primary);
  caret-color: var(--el-color-primary);
  font-size: 15px;
}
.query input::placeholder {
  color: var(--el-text-color-secondary);
}
.close-search {
  width: 32px;
  height: 32px;
}
.close-search:hover,
.close-search:focus-visible {
  color: var(--el-text-color-primary);
  background: var(--el-fill-color);
}
.results {
  overflow-y: auto;
  overscroll-behavior: contain;
  max-height: min(48vh, 416px);
  max-height: min(48dvh, 416px);
  padding: 8px;
  scrollbar-width: thin;
}
.results button {
  gap: 10px;
  padding: 0 12px;
  width: 100%;
  height: 40px;
  text-align: left;
  font-size: 14px;
  color: var(--el-text-color-primary);
}
.results button[aria-selected="true"] {
  background: color-mix(in srgb, var(--el-color-primary) 11%, var(--el-bg-color-overlay));
}
.quick {
  gap: 8px;
  overflow-x: auto;
  padding: 14px 18px;
  scroll-padding-inline: 12px;
}
.tabs-label {
  flex: none;
  margin-right: 4px;
  font-size: 12px;
  color: var(--palette-muted);
}
.quick button {
  flex: none;
  width: auto;
  max-width: 70%;
  height: 30px;
  padding-inline: 12px;
  font-size: 13px;
  border-radius: 16px;
  background: var(--el-fill-color-light);
}
.quick button[aria-selected="true"] {
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--el-color-primary) 45%, transparent);
}
.quick .page-title {
  max-width: 100%;
}
.page-title,
.path {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.page-title {
  flex: none;
  max-width: 55%;
}
.current,
.path {
  font-size: 12px;
  color: var(--palette-muted);
}
.current {
  flex: none;
}
.path {
  margin-left: auto;
}
.enter {
  margin-left: auto;
  flex: none;
  color: var(--el-color-primary);
}
.path + .enter {
  margin-left: 0;
}
.no-results {
  margin: 0;
  padding: 32px 16px;
  text-align: center;
  color: var(--palette-muted);
}
.shortcuts {
  gap: 18px;
  border-top: 1px solid var(--el-border-color-lighter);
  background: var(--el-fill-color-extra-light);
  padding: 10px 18px;
  color: var(--palette-muted);
  font-size: 12px;
}
.shortcuts span {
  gap: 5px;
}
.shortcuts span:last-child {
  margin-left: auto;
}
kbd {
  height: 20px;
  min-width: 20px;
  padding-inline: 4px;
  border: 1px solid var(--el-border-color-light);
  border-radius: 5px;
  background: var(--el-bg-color-overlay);
  font: inherit;
}
kbd + kbd {
  margin-left: -3px;
}
kbd svg {
  font-size: 13px;
}
@media (max-height: 480px) {
  :global(.el-dialog.page-search-dialog) {
    margin-top: 12px;
  }
  .shortcuts {
    display: none;
  }
}
@media (max-width: 600px) {
  :global(.el-dialog.page-search-dialog) {
    margin-top: 12px;
  }
  .query {
    padding: 6px 8px 6px 16px;
  }
  .query input {
    font-size: 16px;
  }
  .close-search {
    width: 38px;
    height: 38px;
  }
  .results button {
    height: 44px;
  }
  .results button {
    padding-inline: 9px;
    gap: 8px;
  }
  .quick {
    padding: 10px 12px;
  }
  .quick button {
    height: 36px;
    border-radius: 18px;
  }
  .page-title {
    flex: 0 1 auto;
    max-width: 100%;
    min-width: 0;
  }
  .path {
    max-width: 40%;
  }
  .shortcuts,
  .enter {
    display: none;
  }
}
</style>
