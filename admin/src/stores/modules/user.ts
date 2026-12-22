import { defineStore } from "pinia";
import { getAdminSession, loginAdmin, logoutAdmin, type MiraUser } from "@/api/mira/index.ts";

let pendingSessionPromise: Promise<void> | null = null;

const useUserStore = defineStore("user", {
  state: () => ({
    user: null as MiraUser | null,
    setup: false,
    sessionLoaded: false,
    connectionError: "",
    // Keep token / loginName fields compatible with Koi-UI conventions
    token: "",
    loginName: "",
  }),
  getters: {
    isAuthenticatedAdmin: (state) => Boolean(state.user && state.user.admin),
  },
  actions: {
    setToken(token: string) {
      this.token = token;
      if (!token) {
        this.user = null;
        this.loginName = "";
      }
    },
    setLoginName(loginName: string) {
      this.loginName = loginName;
    },
    applySession(user: MiraUser | null, setup: boolean) {
      this.user = user;
      this.setup = setup;
      this.sessionLoaded = true;
      this.connectionError = "";
      if (user && user.admin) {
        this.token = "mira-admin-session";
        this.loginName = user.name;
      } else {
        this.token = "";
        this.loginName = user?.name || "";
      }
    },
    async fetchSession(force = false) {
      if (this.sessionLoaded && !force) return;
      if (pendingSessionPromise && !force) return pendingSessionPromise;

      const task = (async () => {
        try {
          const res = await getAdminSession();
          this.applySession(res.user, res.setup);
        } catch (err) {
          this.connectionError =
            err instanceof Error ? err.message : "无法连接账号服务，请检查 Go 后台。";
          this.sessionLoaded = true;
          this.user = null;
          this.setup = false;
          this.token = "";
        } finally {
          pendingSessionPromise = null;
        }
      })();

      pendingSessionPromise = task;
      return task;
    },
    async login(payload: { name: string; password: string; code?: string }) {
      const user = await loginAdmin(payload);
      this.applySession(user, false);
      return user;
    },
    async logout() {
      try {
        await logoutAdmin();
      } catch {
        // Always clear local state even if backend session already expired
      } finally {
        this.user = null;
        this.token = "";
        this.loginName = "";
        this.sessionLoaded = false;
      }
    },
  },
});

export default useUserStore;
