import { type RouteRecordRaw } from "vue-router";
import { HOME_URL, LOGIN_URL } from "@/config";

const Layout = () => import("@/layouts/index.vue");

export const layoutRouter: RouteRecordRaw[] = [
  {
    path: "/",
    name: "layout",
    component: Layout,
    redirect: HOME_URL,
    children: [
      {
        path: HOME_URL,
        name: "homePage",
        component: () => import("@/views/home/index.vue"),
        meta: {
          menuId: "-2",
          title: "menu.home.work.name",
          icon: "Dashboard",
          isVisible: "1",
          linkUrl: "",
          isKeepAlive: "1",
          isTag: "0",
          isAffix: "1",
        },
      },
    ],
  },
  {
    path: LOGIN_URL,
    name: "login",
    component: () => import("@/views/login/index.vue"),
    meta: {
      title: "menu.login.auth",
    },
  },
];

/**
 * staticRouter[静态菜单路由，用于侧边栏与面包屑]
 */
export const staticRouter: RouteRecordRaw[] = [
  {
    path: HOME_URL,
    name: "homePage",
    component: () => import("@/views/home/index.vue"),
    meta: {
      menuId: "-2",
      title: "menu.home.work.name",
      icon: "Dashboard",
      isVisible: "1",
      linkUrl: "",
      isKeepAlive: "1",
      isTag: "0",
      isAffix: "1",
    },
  },
];

/**
 * errorRouter[错误页面路由]
 */
export const errorRouter: RouteRecordRaw[] = [
  {
    path: "/403",
    name: "403",
    component: () => import("@/views/error/403.vue"),
    meta: {
      menuId: "-403",
      title: "menu.coding.403.name",
      icon: "QuestionFilled",
      isVisible: "0",
      linkUrl: "",
      isKeepAlive: "0",
      isTag: "0",
      isAffix: "0",
    },
  },
  {
    path: "/404",
    name: "404",
    component: () => import("@/views/error/404.vue"),
    meta: {
      menuId: "-404",
      title: "menu.coding.404.name",
      icon: "CircleCloseFilled",
      isVisible: "0",
      linkUrl: "",
      isKeepAlive: "0",
      isTag: "0",
      isAffix: "0",
    },
  },
  {
    path: "/500",
    name: "500",
    component: () => import("@/views/error/500.vue"),
    meta: {
      menuId: "-500",
      title: "menu.coding.500.name",
      icon: "WarningFilled",
      isVisible: "0",
      linkUrl: "",
      isKeepAlive: "0",
      isTag: "0",
      isAffix: "0",
    },
  },
  {
    path: "/:pathMatch(.*)*",
    component: () => import("@/views/error/404.vue"),
  },
];
