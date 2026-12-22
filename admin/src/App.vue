<template>
  <el-config-provider :locale="locale" :size="dimension">
    <router-view />
  </el-config-provider>
</template>

<script setup lang="ts">
import { onMounted, onUnmounted, nextTick, computed } from "vue";
import { useI18n } from "vue-i18n";
import { useRouter } from "vue-router";
import { getBrowserLang } from "@/utils/index.ts";
import { useTheme } from "@/utils/theme.ts";
import en from "element-plus/es/locale/lang/en";
import zhCn from "element-plus/es/locale/lang/zh-cn";
import useGlobalStore from "@/stores/modules/global.ts";
import useUserStore from "@/stores/modules/user.ts";
import useAuthStore from "@/stores/modules/auth.ts";
import { LOGIN_URL } from "@/config/index.ts";

const globalStore = useGlobalStore();
const userStore = useUserStore();
const authStore = useAuthStore();
const router = useRouter();

const dimension = computed(() => globalStore.dimension);
const { initThemeConfig } = useTheme();
const i18n = useI18n();

const handleUnauthorized = () => {
  userStore.setToken("");
  userStore.sessionLoaded = false;
  authStore.$reset();
  if (router.currentRoute.value.path !== LOGIN_URL) {
    router.replace(LOGIN_URL);
  }
};

onMounted(() => {
  handleThemeConfig();
  handleI18nConfig();
  window.addEventListener("mira-admin-unauthorized", handleUnauthorized);
});

onUnmounted(() => {
  window.removeEventListener("mira-admin-unauthorized", handleUnauthorized);
});

const locale = computed(() => {
  if (globalStore.language == "zh") return zhCn;
  if (globalStore.language == "en") return en;
  return getBrowserLang() == "zh" ? zhCn : en;
});

const handleI18nConfig = () => {
  const language = globalStore.language ?? getBrowserLang();
  i18n.locale.value = language;
  globalStore.setGlobalState("language", language);
};

const handleThemeConfig = () => {
  nextTick(() => {
    initThemeConfig();
  });
};
</script>

<style scoped></style>
