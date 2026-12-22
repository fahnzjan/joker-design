import { defineStore } from "pinia";
import { staticRouter } from "@/routers/modules/staticRouter";
import { generateRoutes, generateFlattenRoutes } from "@/utils/filterRoute.ts";
import { getShowStaticAndDynamicMenuList, getAllBreadcrumbList } from "@/utils/index.ts";
import useUserStore from "@/stores/modules/user.ts";

const miraDynamicMenus = [
  {
    menuId: 10,
    menuName: "menu.mira.creative.name",
    parentId: 0,
    menuType: "1",
    path: "/mira/creative",
    name: "miraCreativeGroup",
    component: "",
    icon: "Creative",
    isVisible: "1",
    linkUrl: "",
    isKeepAlive: "1",
    isTag: "0",
    isAffix: "0",
    redirect: "/mira/generations",
  },
  {
    menuId: 100,
    menuName: "menu.mira.generations.name",
    parentId: 10,
    menuType: "2",
    path: "/mira/generations",
    name: "miraGenerationsPage",
    component: "mira/generations/index",
    isVisible: "1",
    linkUrl: "",
    isKeepAlive: "1",
    isTag: "0",
    isAffix: "0",
    redirect: "",
  },
  {
    menuId: 103,
    menuName: "menu.mira.presets.name",
    parentId: 10,
    menuType: "2",
    path: "/mira/presets",
    name: "miraPresetsPage",
    component: "mira/presets/index",
    isVisible: "1",
    linkUrl: "",
    isKeepAlive: "1",
    isTag: "0",
    isAffix: "0",
    redirect: "",
  },
  {
    menuId: 20,
    menuName: "menu.mira.access.name",
    parentId: 0,
    menuType: "1",
    path: "/mira/access",
    name: "miraAccessGroup",
    component: "",
    icon: "Access",
    isVisible: "1",
    linkUrl: "",
    isKeepAlive: "1",
    isTag: "0",
    isAffix: "0",
    redirect: "/mira/tokens",
  },
  {
    menuId: 101,
    menuName: "menu.mira.tokens.name",
    parentId: 20,
    menuType: "2",
    path: "/mira/tokens",
    name: "miraTokensPage",
    component: "mira/tokens/index",
    isVisible: "1",
    linkUrl: "",
    isKeepAlive: "1",
    isTag: "0",
    isAffix: "0",
    redirect: "",
  },
  {
    menuId: 102,
    menuName: "menu.mira.users.name",
    parentId: 20,
    menuType: "2",
    path: "/mira/users",
    name: "miraUsersPage",
    component: "mira/users/index",
    isVisible: "1",
    linkUrl: "",
    isKeepAlive: "1",
    isTag: "0",
    isAffix: "0",
    redirect: "",
  },
];

const authStore = defineStore("auth", {
  state: (): any => {
    return {
      menuList: [],
      recursiveMenuList: [],
      breadcrumbList: [],
      roleList: [],
      buttonList: [],
      loginUser: {
        userId: "",
        loginName: "",
        sex: "",
        avatar: "",
      },
    };
  },
  actions: {
    async listRouters() {
      this.menuList = generateFlattenRoutes(miraDynamicMenus.filter((m) => m.menuType === "2"));
      this.recursiveMenuList = getShowStaticAndDynamicMenuList(staticRouter).concat(
        generateRoutes(getShowStaticAndDynamicMenuList(miraDynamicMenus), 0),
      );
      this.breadcrumbList = staticRouter.concat(generateRoutes(miraDynamicMenus, 0));
    },
    async getLoginUserInfo() {
      const userStore = useUserStore();
      const user = userStore.user;
      this.roleList = user?.admin ? ["ADMIN"] : [];
      this.buttonList = ["*"];
      this.loginUser = {
        userId: user?.id || "",
        loginName: user?.name || "管理员",
        sex: "",
        avatar: "",
      };
    },
  },
  getters: {
    getButtonList: (state) => state.buttonList,
    getMenuList: (state) => state.menuList,
    showMenuList: (state) => state.recursiveMenuList,
    getBreadcrumbList: (state) => getAllBreadcrumbList(state.breadcrumbList),
  },
});

export default authStore;
