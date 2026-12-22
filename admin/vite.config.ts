import { defineConfig, loadEnv, type ConfigEnv, type UserConfig } from "vite";
import vue from "@vitejs/plugin-vue";
import vueSetupExtend from "vite-plugin-vue-setup-extend";
import Unocss from "unocss/vite";
import viteCompression from "vite-plugin-compression";
import path from "path";

export default defineConfig(({ mode }: ConfigEnv): UserConfig => {
  const env = loadEnv(mode, process.cwd());
  const backendTarget = (
    process.env.MIRA_BACKEND_URL ||
    env.VITE_SERVER ||
    "http://127.0.0.1:8787"
  ).replace(/\/+$/, "");

  // Admin-only same-origin proxy to Go backend (keeps mira_admin HttpOnly cookie scoped to /api/mira/admin).
  const adminProxy = {
    "^/api/mira/admin(?:$|\\?|/(?:session|login|logout|users|tokens(?:/reorder)?|remove|discover|generations|presets(?:/remove)?)(?:$|\\?)|/assets/[a-f0-9]{48}(?:-ref|-\\d+)\\.(?:png|jpg|jpeg|webp)$)":
      {
        target: backendTarget,
        changeOrigin: false,
        rewrite: (reqPath: string) => reqPath.replace(/^\/api\/mira/, ""),
      },
  };

  return {
    plugins: [vue(), Unocss(), vueSetupExtend(), viteCompression()],
    resolve: {
      alias: {
        // 同步替换 Element Plus 内置的表单、分页、弹窗等控件图标。
        "@element-plus/icons-vue": path.resolve("./src/icons.ts"),
        "@": path.resolve("./src"),
        "~": path.resolve("./src"),
      },
    },
    css: {
      preprocessorOptions: {
        scss: {
          additionalData: '@use "@/styles/variable.scss" as *;',
        },
      },
    },
    server: {
      host: "0.0.0.0",
      port: 3001,
      hmr: true,
      open: false,
      proxy: adminProxy,
    },
    preview: {
      host: "0.0.0.0",
      port: 3001,
      proxy: adminProxy,
    },
    esbuild: {
      drop: env.VITE_DROP_CONSOLE === "true" ? ["console", "debugger"] : [],
    },
    optimizeDeps: {
      include: [
        "vue",
        "vue-router",
        "pinia",
        "axios",
        "@vueuse/core",
        "echarts",
        "vue-i18n",
        "sortablejs",
      ],
    },
  };
});
