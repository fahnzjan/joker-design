<template>
  <div class="user-container">
    <el-popover
      placement="bottom-end"
      :width="230"
      :trigger="touch ? 'click' : 'hover'"
      :show-arrow="false"
      :offset="2"
      popper-style="border-radius: 10px; box-shadow: 0 8px 32px rgba(0, 0, 0, 0.14);"
    >
      <template #reference>
        <button
          type="button"
          class="header-tool header-avatar"
          :aria-label="userName"
          :title="userName"
        >
          <span class="user-avatar-badge select-none">{{ avatarInitial }}</span>
        </button>
      </template>

      <div class="user-card-content">
        <div class="user-card-header">
          <div class="user-avatar-badge user-avatar-badge--lg select-none">
            {{ avatarInitial }}
          </div>
          <div class="user-info">
            <div class="user-name">{{ userName }}</div>
            <div class="user-role">系统管理员</div>
          </div>
        </div>
        <div class="user-card-footer">
          <el-button icon="SwitchButton" plain :loading="loggingOut" @click="handleLogout">
            {{ $t("header.logout") }}
          </el-button>
        </div>
      </div>
    </el-popover>
  </div>
</template>

<script setup lang="ts">
import { computed, ref } from "vue";
import { useMediaQuery } from "@vueuse/core";
import { useRouter } from "vue-router";
import { koiSessionStorage } from "@/utils/storage.ts";
import { LOGIN_URL } from "@/config";
import useAuthStore from "@/stores/modules/auth.ts";
import useUserStore from "@/stores/modules/user.ts";
import useTabsStore from "@/stores/modules/tabs.ts";
import useKeepAliveStore from "@/stores/modules/keepAlive.ts";

const authStore = useAuthStore();
const userStore = useUserStore();
const tabsStore = useTabsStore();
const keepAliveStore = useKeepAliveStore();
const router = useRouter();
const loggingOut = ref(false);

const touch = useMediaQuery("(hover: none)");
const userName = computed(() => userStore.user?.name || userStore.loginName || "管理员");
const avatarInitial = computed(() => (userName.value.trim().charAt(0) || "M").toUpperCase());

const handleLogout = async () => {
  if (loggingOut.value) return;
  loggingOut.value = true;
  try {
    await userStore.logout();
    koiSessionStorage.clear();
    tabsStore.$reset();
    keepAliveStore.$reset();
    authStore.$reset();
    await router.replace(LOGIN_URL);
  } finally {
    loggingOut.value = false;
  }
};
</script>

<style lang="scss" scoped>
.user-container {
  position: relative;
  display: flex;
  align-items: center;
}

.user-avatar-badge {
  width: 28px;
  height: 28px;
  border-radius: 50%;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 13px;
  font-weight: 600;
  color: #ffffff;
  background: linear-gradient(135deg, #ff7a49, #ff5637);
  cursor: pointer;
  flex-shrink: 0;

  &--lg {
    width: 36px;
    height: 36px;
    font-size: 15px;
    cursor: default;
    &:hover {
      transform: none;
    }
  }
}

.user-card-content {
  padding: 0;
}

.user-card-header {
  display: flex;
  align-items: center;
  padding-bottom: 12px;
  border-bottom: 1px solid var(--el-border-color-lighter);
}

.user-info {
  margin-left: 12px;
  flex: 1;
  min-width: 0;
}

.user-name {
  font-size: 15px;
  font-weight: 600;
  color: var(--el-text-color-primary);
  margin-bottom: 3px;
  line-height: 1.25;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.user-role {
  font-size: 12px;
  color: var(--el-text-color-secondary);
  line-height: 1.2;
}

.user-card-footer {
  display: flex;
  align-items: center;
  padding-top: 12px;
  .el-button {
    width: 100%;
  }
}
</style>
