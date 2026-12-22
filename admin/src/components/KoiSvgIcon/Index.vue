<template>
  <component :is="glyph" :width="width" :height="height" :color="color" />
</template>

<script setup lang="ts">
import { computed } from "vue";
import * as icons from "@/icons";

const props = withDefaults(
  defineProps<{
    name?: string;
    color?: string;
    width?: string | number;
    height?: string | number;
  }>(),
  { width: 18, height: 18, color: "currentColor" },
);

// 兼容旧标签页和本地保存的菜单图标。
const aliases: Record<string, keyof typeof icons> = {
  "koi-work": "Dashboard",
  "koi-home": "HomeFilled",
  "koi-mobile-menu": "Menu",
  "koi-align-left": "Menu",
  "koi-arrow-left-right": "Switch",
  "koi-fullscreen-exit": "ExitFullScreen",
  "koi-maximize": "FullScreen",
  "koi-setting": "Setting",
  "koi-refresh-arrow": "Refresh",
  "koi-search": "Search",
  "koi-translate": "Language",
  "koi-convert-cube": "Dimension",
  "koi-left": "Fold",
  "koi-right": "Expand",
  "koi-moon-side": "Moon",
  "koi-sun-line": "Sunny",
  "koi-monitor": "Monitor",
  "koi-affixed": "Pin",
  "koi-pinned": "Pin",
  "koi-unpinned": "Unpin",
};

const glyph = computed(() => {
  const name = props.name || "Sunny";
  return icons[aliases[name] ?? (name as keyof typeof icons)] ?? icons.Menu;
});
</script>
