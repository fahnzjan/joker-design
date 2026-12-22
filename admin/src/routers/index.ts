import {
  createRouter,
  createWebHashHistory,
  createWebHistory,
  type RouteLocationNormalized,
} from "vue-router";
import { layoutRouter, errorRouter } from "@/routers/modules/staticRouter";
import nprogress from "@/utils/nprogress";
import useUserStore from "@/stores/modules/user.ts";
import useAuthStore from "@/stores/modules/auth.ts";
import { HOME_URL, LOGIN_URL, ROUTER_WHITE_LIST } from "@/config/index.ts";
import { ElMessageBox } from "element-plus";
import { useDebounceFn } from "@vueuse/core";
import { initDynamicRouter, isDynamicRoutesMissing } from "@/routers/modules/dynamicRouter.ts";
import { getMenuLanguage, isPathMatch } from "@/utils/index.ts";

const mode = import.meta.env.VITE_ROUTER_MODE || "history";

const routerMode: Record<string, () => ReturnType<typeof createWebHistory>> = {
  hash: () => createWebHashHistory(),
  history: () => createWebHistory(),
};

const router = createRouter({
  history: (routerMode[mode] || routerMode.history)(),
  routes: [...layoutRouter, ...errorRouter],
  strict: false,
  scrollBehavior() {
    return { left: 0, top: 0 };
  },
});

router.beforeEach(async (to: RouteLocationNormalized, from: RouteLocationNormalized) => {
  const userStore = useUserStore();
  const authStore = useAuthStore();

  nprogress.start();
  const pageTitle = getMenuLanguage(to.meta?.title as string);
  document.title = pageTitle ? `${pageTitle} · 小丑创作 管理后台` : "小丑创作 管理后台";

  // Sync real session from Go backend on first navigation
  if (!userStore.sessionLoaded) {
    await userStore.fetchSession();
  }

  if (to.path.toLocaleLowerCase() === LOGIN_URL) {
    if (userStore.isAuthenticatedAdmin) {
      return from.fullPath && from.fullPath !== LOGIN_URL ? from.fullPath : HOME_URL;
    }
    resetRouter();
    return true;
  }

  if (ROUTER_WHITE_LIST.some((pattern: string) => isPathMatch(pattern, to.path))) {
    return true;
  }

  if (!userStore.isAuthenticatedAdmin) {
    return { path: LOGIN_URL, replace: true };
  }

  const menuList = authStore.getMenuList;
  if (!menuList.length || isDynamicRoutesMissing(menuList)) {
    try {
      await initDynamicRouter();
      if (!userStore.isAuthenticatedAdmin) {
        return { path: LOGIN_URL, replace: true };
      }
      return { ...to, replace: true };
    } catch {
      return { path: LOGIN_URL, replace: true };
    }
  }

  return true;
});

export const resetRouter = () => {
  const authStore = useAuthStore();
  if (!authStore.getMenuList.length) {
    return;
  }
  authStore.getMenuList.forEach((route: any) => {
    const { name } = route;
    if (name && router.hasRoute(name)) {
      router.removeRoute(name);
    }
  });
};

router.onError((error: any) => {
  nprogress.done();
  console.warn("路由错误", error.message);
  if (error.message.includes("Failed to fetch dynamically imported module")) {
    failFetchModule();
  }
});

router.afterEach(() => {
  nprogress.done();
});

export const failFetchModule = useDebounceFn(() => {
  ElMessageBox.confirm("页面加载失败，是否刷新?", "提示", {
    type: "warning",
    confirmButtonText: "刷新",
    cancelButtonText: "取消",
  })
    .then(() => {
      window.location.reload();
    })
    .catch(() => {});
}, 1500);

export default router;
