<template>
  <el-tooltip
    :content="tooltipLabel"
    :disabled="dropdownOpen"
    :trigger-keys="toolbar ? [] : undefined"
    placement="bottom"
  >
    <div :class="toolbar ? 'header-theme' : 'inline-flex'">
      <el-dropdown
        trigger="click"
        placement="bottom"
        popper-class="theme-mode-dropdown"
        @command="handleSelectMode"
        @visible-change="dropdownOpen = $event"
      >
        <button
          v-if="toolbar"
          ref="triggerRef"
          type="button"
          class="header-tool"
          :aria-label="tooltipLabel"
        >
          <KoiGlobalIcon :name="currentIcon" />
        </button>
        <button
          v-else
          ref="triggerRef"
          type="button"
          :aria-label="tooltipLabel"
          class="theme-pill-trigger hover:bg-[--el-header-icon-hover-bg-color] koi-icon w-36px h-36px rounded-md flex flex-justify-center flex-items-center koi-scale-i"
        >
          <KoiGlobalIcon :name="currentIcon" :size="size" />
        </button>

        <template #dropdown>
          <el-dropdown-menu>
            <el-dropdown-item
              v-for="item in modeOptions"
              :key="item.value"
              :command="item.value"
              :class="{ 'is-active': currentMode === item.value }"
              @pointerdown="capturePointerOrigin"
            >
              <span class="theme-mode-option">
                <span class="theme-mode-option__main">
                  <KoiGlobalIcon :name="item.icon" :size="16" />
                  <span>{{ item.label }}</span>
                </span>
                <el-icon v-if="currentMode === item.value" class="theme-mode-option__check">
                  <Check />
                </el-icon>
              </span>
            </el-dropdown-item>
          </el-dropdown-menu>
        </template>
      </el-dropdown>
    </div>
  </el-tooltip>
</template>

<script setup lang="ts">
import { computed, ref } from "vue";
import { useI18n } from "vue-i18n";
import { Check } from "@/icons";
import type { ThemeMode } from "@/stores/interface/index.ts";
import useGlobalStore from "@/stores/modules/global.ts";
import { useTheme } from "@/utils/theme.ts";

const globalStore = useGlobalStore();
const { setThemeMode } = useTheme();
const { t } = useI18n();

defineProps({
  toolbar: Boolean,
  size: {
    type: Number,
    default: 18,
  },
});

const dropdownOpen = ref(false);
const triggerRef = ref<HTMLElement>();
const lastPointerOrigin = ref<{ x: number; y: number } | null>(null);

const currentMode = computed<ThemeMode>(() => {
  const mode = globalStore.themeMode;
  return mode === "light" || mode === "dark" || mode === "system" ? mode : "system";
});

const modeOptions = computed<Array<{ value: ThemeMode; label: string; icon: string }>>(() => [
  { value: "light", label: t("header.lightMode"), icon: "koi-sun-line" },
  { value: "dark", label: t("header.darkMode"), icon: "koi-moon-side" },
  { value: "system", label: t("header.systemMode"), icon: "koi-monitor" },
]);

const currentIcon = computed(() => {
  if (currentMode.value === "dark") return "koi-moon-side";
  if (currentMode.value === "light") return "koi-sun-line";
  return "koi-monitor";
});

const currentModeLabel = computed(() => {
  if (currentMode.value === "dark") return t("header.darkMode");
  if (currentMode.value === "light") return t("header.lightMode");
  return t("header.systemMode");
});

const tooltipLabel = computed(() =>
  globalStore.language === "en"
    ? `${t("header.themeMode")}: ${currentModeLabel.value}`
    : `${t("header.themeMode")}：${currentModeLabel.value}`,
);

const capturePointerOrigin = (event: PointerEvent) => {
  lastPointerOrigin.value = { x: event.clientX, y: event.clientY };
};

const getTriggerCenter = () => {
  const rect = triggerRef.value?.getBoundingClientRect();
  if (!rect) return undefined;
  return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
};

const handleSelectMode = (command: ThemeMode) => {
  const origin = lastPointerOrigin.value ?? getTriggerCenter();
  lastPointerOrigin.value = null;
  void setThemeMode(command, origin);
};
</script>

<style lang="scss" scoped>
.header-theme {
  display: flex;
}

.theme-pill-trigger {
  padding: 0;
  background: transparent;
  border: 0;
  cursor: pointer;
}
</style>

<style lang="scss">
.theme-mode-dropdown {
  .theme-mode-option {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    width: 100%;
    min-width: 122px;

    .theme-mode-option__main {
      display: inline-flex;
      align-items: center;
      gap: 8px;

      .el-icon {
        margin-right: 0;
      }
    }

    .theme-mode-option__check {
      margin-right: 0;
      font-size: 14px;
      color: var(--el-color-primary);
    }
  }

  .el-dropdown-menu__item.is-active {
    font-weight: 500;
    color: var(--el-color-primary);
    background-color: var(--el-color-primary-light-9);
  }
}
</style>
