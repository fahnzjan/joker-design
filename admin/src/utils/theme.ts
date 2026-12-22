/**
 * 主题运行时同步
 *
 * ┌─────────────────────────────────────────────────────────────┐
 * │  设计原则：能 CSS 就不 JS                                      │
 * ├─────────────────────────────────────────────────────────────┤
 * │  布局主题（header / aside / menu / optimum）                  │
 * │    → theme-vars.scss，切换 html class 即可，浏览器即时重算       │
 * │    → 替代原 config/theme.ts + 循环 setProperty（慢、易卡顿）    │
 * ├─────────────────────────────────────────────────────────────┤
 * │  用户主题色 themeColor（#2992FF 等）                           │
 * │    → themeColor.ts，仅写入 primary + light-1~9 + dark-2       │
 * │    → EP 组件内部按 hex 解析，无法用 color-mix / rgba 替代       │
 * └─────────────────────────────────────────────────────────────┘
 *
 * html class 与 store 映射（applyTheme）：
 *   dark              ← isDark
 *   header-inverted   ← headerInverted && !isDark（暗色下反转无意义，由 dark 覆盖）
 *   aside-inverted    ← asideInverted && !isDark
 *   layout-horizontal ← layout === "horizontal"（影响顶栏菜单是否跟随头部反转）
 *   grey-mode / weak-mode ← isGrey / isWeak
 *
 * 菜单反转规则（与改造前 setMenuTheme 一致，现由 CSS 选择器表达）：
 *   侧边栏反转：html.aside-inverted:not(.dark)
 *   横向+头部/侧栏反转：html.layout-horizontal + header-inverted（侧栏反转时 theme 同步加 header-inverted）
 */
import { ElMessage } from "element-plus";
import { storeToRefs } from "pinia";
import { ref, watch } from "vue";
import { DEFAULT_THEME } from "@/config/index.ts";
import type { ThemeMode } from "@/stores/interface/index.ts";
import useGlobalStore from "@/stores/modules/global.ts";
import { applyPrimaryColorVars } from "@/utils/themeColor.ts";

const SYSTEM_DARK_QUERY = "(prefers-color-scheme: dark)";

const isValidThemeMode = (value: unknown): value is ThemeMode =>
  value === "light" || value === "dark" || value === "system";

const systemDarkMediaQuery =
  typeof window !== "undefined" && typeof window.matchMedia === "function"
    ? window.matchMedia(SYSTEM_DARK_QUERY)
    : null;

/** 当前操作系统偏好是否为暗黑模式 */
const systemDark = ref(systemDarkMediaQuery?.matches ?? false);

/** 保证全局只注册一次 watch 与系统主题监听，避免多处 useTheme() 重复监听 */
let themeWatcherInitialized = false;

type TransitionOrigin = MouseEvent | { x: number; y: number };

const resolveOriginPoint = (origin?: TransitionOrigin) => {
  if (origin) {
    if ("clientX" in origin) {
      if (origin.clientX || origin.clientY) {
        return { x: origin.clientX, y: origin.clientY };
      }
    } else if (Number.isFinite(origin.x) && Number.isFinite(origin.y)) {
      return { x: origin.x, y: origin.y };
    }
  }
  return { x: window.innerWidth / 2, y: window.innerHeight / 2 };
};

export const useTheme = () => {
  const globalStore = useGlobalStore();
  const { layout, themeMode, isDark, themeColor, isGrey, isWeak, asideInverted, headerInverted } =
    storeToRefs(globalStore);

  const normalizeThemeMode = (value: unknown): ThemeMode =>
    isValidThemeMode(value) ? value : "system";

  const resolveIsDark = (mode: ThemeMode = normalizeThemeMode(themeMode.value)): boolean => {
    if (mode === "dark") return true;
    if (mode === "light") return false;
    return systemDark.value;
  };

  /** 灰度 / 色弱：filter 作用于 body，用 class 控制即可 */
  const applyGreyOrWeak = () => {
    const html = document.documentElement;
    html.classList.toggle("grey-mode", isGrey.value);
    html.classList.toggle("weak-mode", isWeak.value);
  };

  /**
   * 核心同步：只改 class + 主题色阶
   * class 变更后 theme-vars.scss 中的变量自动切换，无需 JS 逐个 setProperty
   */
  const applyTheme = () => {
    const html = document.documentElement;
    html.classList.toggle("dark", isDark.value);
    html.style.colorScheme = isDark.value ? "dark" : "light";
    const effectiveHeaderInverted =
      headerInverted.value || (layout.value === "horizontal" && asideInverted.value);
    html.classList.toggle("header-inverted", effectiveHeaderInverted && !isDark.value);
    html.classList.toggle("aside-inverted", asideInverted.value && !isDark.value);
    html.classList.toggle("layout-horizontal", layout.value === "horizontal");
    applyPrimaryColorVars(html, themeColor.value || DEFAULT_THEME, isDark.value);
  };

  /** 将 themeMode 与系统主题偏好同步到 isDark 与 DOM */
  const syncThemeMode = () => {
    const mode = normalizeThemeMode(themeMode.value);
    if (themeMode.value !== mode) {
      globalStore.setGlobalState("themeMode", mode);
    }
    const nextIsDark = resolveIsDark(mode);
    if (isDark.value !== nextIsDark) {
      globalStore.setGlobalState("isDark", nextIsDark);
    }
    applyTheme();
  };

  /** 灰度与色弱互斥，开启一项时关闭另一项 */
  const changeGreyOrWeak = (type: "grey" | "weak", value: boolean) => {
    const html = document.documentElement;
    html.classList.toggle("grey-mode", type === "grey" && value);
    html.classList.toggle("weak-mode", type === "weak" && value);
    const propName = type === "grey" ? "isWeak" : "isGrey";
    globalStore.setGlobalState(propName, false);
  };

  if (!themeWatcherInitialized) {
    themeWatcherInitialized = true;
    if (systemDarkMediaQuery) {
      const handleSystemThemeChange = (event: MediaQueryListEvent) => {
        systemDark.value = event.matches;
      };
      if (typeof systemDarkMediaQuery.addEventListener === "function") {
        systemDarkMediaQuery.addEventListener("change", handleSystemThemeChange);
      } else if (typeof systemDarkMediaQuery.addListener === "function") {
        systemDarkMediaQuery.addListener(handleSystemThemeChange);
      }
    }
    watch([themeMode, systemDark], syncThemeMode, { immediate: true });
    watch([layout, isDark, themeColor, asideInverted, headerInverted], applyTheme, {
      immediate: true,
    });
    watch([isGrey, isWeak], applyGreyOrWeak, { immediate: true });
  }

  /** 切换主题模式（明亮 / 暗黑 / 跟随系统），实际明暗变化时附带平滑过渡 */
  const setThemeMode = async (mode: ThemeMode, origin?: TransitionOrigin) => {
    const targetMode = normalizeThemeMode(mode);
    const nextIsDark = resolveIsDark(targetMode);
    const visualChanged = nextIsDark !== isDark.value;

    const applyModeChange = () => {
      globalStore.setGlobalState("themeMode", targetMode);
      if (isDark.value !== nextIsDark) {
        globalStore.setGlobalState("isDark", nextIsDark);
      }
      applyTheme();
    };

    const prefersReducedMotion =
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    const startViewTransition = (
      document as { startViewTransition?: (callback: () => void) => { ready: Promise<void> } }
    ).startViewTransition;

    if (!visualChanged || !startViewTransition || prefersReducedMotion) {
      applyModeChange();
      return;
    }

    const { x, y } = resolveOriginPoint(origin);
    const endRadius = Math.hypot(
      Math.max(x, window.innerWidth - x),
      Math.max(y, window.innerHeight - y),
    );
    const transition = startViewTransition.call(document, applyModeChange);
    await transition.ready;
    const clipPath = [`circle(0px at ${x}px ${y}px)`, `circle(${endRadius}px at ${x}px ${y}px)`];
    document.documentElement.animate(
      {
        clipPath: nextIsDark ? clipPath : [...clipPath].reverse(),
      },
      {
        duration: 300,
        easing: "ease-in",
        fill: "both",
        pseudoElement: nextIsDark ? "::view-transition-new(root)" : "::view-transition-old(root)",
      },
    );
  };

  /** 兼容保留：同步当前暗色状态 */
  const switchDark = () => {
    syncThemeMode();
  };

  /** 主题配置面板选色：更新 store 并重算色阶（布局 class 不变） */
  const changeThemeColor = (val: string | null) => {
    if (!val) {
      val = DEFAULT_THEME;
      ElMessage({ type: "success", message: "主题颜色已重置为默认主题" });
    }
    globalStore.setGlobalState("themeColor", val);
    applyPrimaryColorVars(document.documentElement, val, isDark.value);
  };

  /** App.vue 挂载时调用，与 watch immediate 效果重叠，保留以兼容显式初始化 */
  const initThemeConfig = () => {
    syncThemeMode();
    applyGreyOrWeak();
  };

  return {
    initThemeConfig,
    switchDark,
    setThemeMode,
    systemDark,
    changeThemeColor,
    changeGreyOrWeak,
    applyTheme,
  };
};
