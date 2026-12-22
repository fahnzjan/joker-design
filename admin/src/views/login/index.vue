<template>
  <div class="w-screen h-screen">
    <el-row class="h-100%">
      <!-- 顶部主题与语言工具栏 -->
      <div
        class="flex flex-items-center pos-absolute top-12px right-14px z-10 h-40px p-y-2px p-x-12px bg-#F4F4F5 dark:bg-#141414 border-1px border-solid border-#E4E7ED dark:border-#4C4D4F rounded-20px shadow-[0_4px_12px_rgb(0_0_0_/_15%)] dark:shadow-[0_4px_12px_rgba(255,255,255,0.1)] transition-all transition-300ms transition-ease"
      >
        <KoiThemeColor></KoiThemeColor>
        <KoiLanguage></KoiLanguage>
        <KoiDark></KoiDark>
      </div>

      <!-- 左侧品牌视觉展示区 -->
      <el-col :lg="15" :md="12" :sm="13" :xs="0" class="flex flex-items-center flex-justify-center">
        <div class="login-background w-100% h-100%">
          <div class="glass-overlay"></div>
          <div
            class="pos-absolute text-center select-none transition-all transition-ease transition-500 content-layer px-32px"
          >
            <img :src="logo" alt="小丑创作" class="w-84px h-84px mx-auto mb-24px drop-shadow-lg" />
            <div
              class="text-3xl font-600 text-[--el-text-color-primary] m-b-12px text-center <lg:text-2xl <md:hidden"
            >
              {{ $t("menu.login.title") }}
            </div>
            <div
              class="text-15px text-[--el-text-color-regular] font-400 text-center max-w-440px mx-auto leading-relaxed <md:hidden"
            >
              {{ $t("menu.login.description") }}
            </div>
          </div>
        </div>
      </el-col>

      <!-- 右侧登录 / 初始化表单区 -->
      <el-col
        :lg="9"
        :md="12"
        :sm="11"
        :xs="24"
        class="dark:bg-#0C0C0C bg-gray-50 flex flex-items-center flex-justify-center flex-col px-24px"
      >
        <div class="w-100% max-w-340px">
          <div class="flex flex-items-center flex-justify-center mb-10px">
            <img :src="logo" alt="小丑创作" class="w-36px h-36px" />
            <div class="m-l-10px font-600 text-xl text-[--el-text-color-primary]">
              {{ $t("menu.login.title") }}
            </div>
          </div>

          <div
            class="flex flex-items-center flex-justify-center space-x-12px text-gray-400 m-y-20px"
          >
            <span class="h-1px w-48px bg-gray-300 dark:bg-#333 inline-block"></span>
            <span class="text-center text-13px">
              {{ isSetup ? "初始化管理员账号" : $t("menu.login.account") }}
            </span>
            <span class="h-1px w-48px bg-gray-300 dark:bg-#333 inline-block"></span>
          </div>

          <!-- 连接异常提示 -->
          <el-alert
            v-if="userStore.connectionError"
            :title="userStore.connectionError"
            type="error"
            show-icon
            :closable="false"
            class="mb-16px"
          >
            <template #default>
              <el-button link type="primary" size="small" @click="retryConnection"
                >重新连接</el-button
              >
            </template>
          </el-alert>

          <!-- 首次初始化引导 -->
          <el-alert
            v-if="isSetup"
            title="从服务器的 backend/data/setup-code.txt 复制一次性初始化码以创建首个管理员。"
            type="warning"
            show-icon
            :closable="false"
            class="mb-16px"
          />

          <el-form
            ref="loginFormRef"
            :model="loginForm"
            :rules="loginRules"
            size="large"
            @submit.prevent="handleSubmit"
          >
            <el-form-item v-if="isSetup" prop="code">
              <el-input
                v-model="loginForm.code"
                type="password"
                show-password
                autocomplete="off"
                placeholder="请输入一次性初始化码"
                :prefix-icon="Key"
              />
            </el-form-item>

            <el-form-item prop="name">
              <el-input
                v-model="loginForm.name"
                type="text"
                autocomplete="username"
                maxlength="40"
                :placeholder="$t('menu.login.form.loginName')"
                :prefix-icon="User"
              />
            </el-form-item>

            <el-form-item prop="password">
              <el-input
                v-model="loginForm.password"
                type="password"
                show-password
                :autocomplete="isSetup ? 'new-password' : 'current-password'"
                :placeholder="isSetup ? '请设置管理员密码' : $t('menu.login.form.password')"
                :prefix-icon="Lock"
                @keydown.enter="handleSubmit"
              />
            </el-form-item>

            <el-alert
              v-if="submitError"
              :title="submitError"
              type="error"
              show-icon
              :closable="false"
              class="mb-16px"
            />

            <el-form-item class="mt-20px">
              <el-button
                type="primary"
                class="w-100%"
                round
                :loading="loading"
                native-type="submit"
              >
                {{ isSetup ? "创建管理员" : $t("menu.login.in") }}
              </el-button>
            </el-form-item>
          </el-form>
        </div>
      </el-col>
    </el-row>
  </div>
</template>

<script lang="ts" setup>
import { computed, onMounted, reactive, ref } from "vue";
import { User, Lock, Key } from "@/icons";
import type { FormInstance, FormRules } from "element-plus";
import { useRouter } from "vue-router";
import { koiMsgSuccess } from "@/utils/koi.ts";
import useUserStore from "@/stores/modules/user.ts";
import useTabsStore from "@/stores/modules/tabs.ts";
import useKeepAliveStore from "@/stores/modules/keepAlive.ts";
import { HOME_URL } from "@/config/index.ts";
import { initDynamicRouter } from "@/routers/modules/dynamicRouter.ts";
import logo from "@/assets/images/logo/admin-logo.svg";
import KoiDark from "@/layouts/components/Header/components/Dark.vue";
import KoiLanguage from "@/layouts/components/Header/components/Language.vue";
import KoiThemeColor from "./components/KoiThemeColor.vue";

const userStore = useUserStore();
const tabsStore = useTabsStore();
const keepAliveStore = useKeepAliveStore();
const router = useRouter();

const loginFormRef = ref<FormInstance>();
const loading = ref(false);
const submitError = ref("");

const isSetup = computed(() => userStore.setup);

const loginForm = reactive({
  code: "",
  name: "",
  password: "",
});

const loginRules = computed<FormRules>(() => ({
  code: isSetup.value ? [{ required: true, message: "请输入一次性初始化码", trigger: "blur" }] : [],
  name: [
    { required: true, message: "请输入管理员用户名", trigger: "blur" },
    { max: 40, message: "用户名最多 40 个字符", trigger: "blur" },
  ],
  password: [{ required: true, message: "请输入密码", trigger: "blur" }],
}));

const retryConnection = async () => {
  submitError.value = "";
  await userStore.fetchSession(true);
};

const handleSubmit = async () => {
  if (!loginFormRef.value || loading.value) return;
  const valid = await loginFormRef.value.validate().catch(() => false);
  if (!valid) return;

  loading.value = true;
  submitError.value = "";
  try {
    const payload: { name: string; password: string; code?: string } = {
      name: loginForm.name.trim(),
      password: loginForm.password,
    };
    if (isSetup.value) {
      payload.code = loginForm.code.trim();
    }
    await userStore.login(payload);
    tabsStore.setTab([]);
    keepAliveStore.setKeepAliveName([]);
    await initDynamicRouter();
    koiMsgSuccess(isSetup.value ? "管理员初始化成功" : "欢迎回到小丑创作 管理后台");
    await router.replace(HOME_URL);
  } catch (err) {
    submitError.value = err instanceof Error ? err.message : "登录失败，请重试。";
  } finally {
    loading.value = false;
  }
};

onMounted(() => {
  void userStore.fetchSession(true);
});
</script>

<style lang="scss" scoped>
.login-background {
  position: relative;
  width: 100%;
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  background:
    radial-gradient(
      ellipse 620px 440px at 84% 18%,
      rgba(var(--el-color-primary-rgb), 0.22),
      transparent 70%
    ),
    radial-gradient(
      500px circle at 20% 82%,
      rgba(var(--el-color-primary-rgb), 0.16),
      transparent 65%
    ),
    radial-gradient(360px circle at 52% 50%, rgba(255, 166, 78, 0.12), transparent 60%),
    var(--el-bg-color-page);
}

.glass-overlay {
  position: absolute;
  inset: 0;
  background: rgba(255, 255, 255, 0.08);
  backdrop-filter: blur(28px);
  -webkit-backdrop-filter: blur(28px);
  z-index: 1;
}

.dark .glass-overlay {
  background: rgba(8, 8, 10, 0.35);
}

.content-layer {
  z-index: 2;
}
</style>
