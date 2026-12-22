<template>
  <div class="mira-home-page">
    <!-- 顶部欢迎卡 -->
    <el-card class="rounded-8px mb-12px" shadow="hover">
      <div class="flex flex-wrap items-center justify-between gap-14px">
        <div class="flex items-center gap-14px">
          <img :src="logo" alt="小丑创作" class="w-46px h-46px flex-shrink-0" />
          <div>
            <div class="text-18px font-600 text-[--el-text-color-primary]">
              欢迎回来，{{ adminName }}
            </div>
            <div class="text-13px text-[--el-text-color-secondary] mt-4px">
              小丑创作 管理后台 · 实时掌握生成素材、Token 消耗、API 令牌与用户权限
            </div>
          </div>
        </div>
        <div class="flex items-center flex-wrap gap-10px">
          <el-button
            type="primary"
            icon="GenerationHistory"
            @click="router.push('/mira/generations')"
          >
            生成记录
          </el-button>
          <el-button icon="PromptPresets" @click="router.push('/mira/presets')">
            提示词预设
          </el-button>
          <el-button icon="Key" @click="router.push('/mira/tokens')"> 令牌管理 </el-button>
          <el-button icon="Users" @click="router.push('/mira/users')"> 用户管理 </el-button>
          <el-button icon="Refresh" :loading="loading" @click="loadOverview"> 刷新数据 </el-button>
        </div>
      </div>
    </el-card>

    <el-alert
      v-if="errorMessage"
      :title="errorMessage"
      type="error"
      show-icon
      :closable="false"
      class="mb-12px"
    >
      <template #default>
        <el-button link type="primary" size="small" @click="loadOverview">重试</el-button>
      </template>
    </el-alert>

    <!-- 核心指标卡 -->
    <el-row :gutter="12" class="mb-12px" v-loading="loading">
      <el-col :xs="24" :sm="12" :lg="6" class="mb-10px">
        <el-card
          shadow="hover"
          class="rounded-8px stat-card cursor-pointer"
          @click="router.push('/mira/generations')"
        >
          <div class="flex items-center justify-between">
            <span class="text-13px text-[--el-text-color-secondary]">累计生成次数</span>
            <el-tag type="success" size="small" effect="light"
              >成功 {{ genStats.completed }}</el-tag
            >
          </div>
          <div class="text-30px font-700 mt-10px text-[--el-text-color-primary]">
            {{ formatNumber(genStats.total) }}
          </div>
        </el-card>
      </el-col>

      <el-col :xs="24" :sm="12" :lg="6" class="mb-10px">
        <el-card
          shadow="hover"
          class="rounded-8px stat-card cursor-pointer"
          @click="router.push('/mira/generations')"
        >
          <div class="flex items-center justify-between">
            <span class="text-13px text-[--el-text-color-secondary]">累计消耗 Token</span>
            <el-tag type="warning" size="small" effect="light">用量统计</el-tag>
          </div>
          <div class="text-30px font-700 mt-10px text-[--el-color-primary]">
            {{ formatNumber(genStats.total_tokens) }}
          </div>
        </el-card>
      </el-col>

      <el-col :xs="24" :sm="12" :lg="6" class="mb-10px">
        <el-card
          shadow="hover"
          class="rounded-8px stat-card cursor-pointer"
          @click="router.push('/mira/tokens')"
        >
          <div class="flex items-center justify-between">
            <span class="text-13px text-[--el-text-color-secondary]">在线可用模型</span>
            <el-tag type="primary" size="small" effect="light">
              启用令牌 {{ activeTokenCount }}/{{ overview.token_count }}
            </el-tag>
          </div>
          <div class="text-30px font-700 mt-10px text-[--el-text-color-primary]">
            {{ uniqueOnlineModels.length }}
          </div>
        </el-card>
      </el-col>

      <el-col :xs="24" :sm="12" :lg="6" class="mb-10px">
        <el-card
          shadow="hover"
          class="rounded-8px stat-card cursor-pointer"
          @click="router.push('/mira/users')"
        >
          <div class="flex items-center justify-between">
            <span class="text-13px text-[--el-text-color-secondary]">注册账号总数</span>
            <el-tag :type="disabledUserCount > 0 ? 'danger' : 'info'" size="small" effect="light">
              停用 {{ disabledUserCount }}
            </el-tag>
          </div>
          <div class="text-30px font-700 mt-10px text-[--el-text-color-primary]">
            {{ overview.user_count }}
          </div>
        </el-card>
      </el-col>
    </el-row>

    <!-- 最近生成记录 -->
    <el-card shadow="hover" class="rounded-8px mb-12px">
      <template #header>
        <div class="flex items-center justify-between">
          <span class="font-600">最近生成记录</span>
          <el-button link type="primary" @click="router.push('/mira/generations')">
            查看全部记录
          </el-button>
        </div>
      </template>
      <el-table v-if="recentGenerations.length" :data="recentGenerations" size="small" border>
        <el-table-column label="素材" width="76" align="center">
          <template #default="{ row }">
            <el-image
              v-if="row.assets && row.assets.length"
              :src="miraAssetUrl(row.assets[0])"
              :preview-src-list="row.assets.map(miraAssetUrl)"
              preview-teleported
              fit="cover"
              class="w-42px h-42px rounded-6px block mx-auto"
            />
            <span v-else class="text-11px text-[--el-text-color-placeholder]">—</span>
          </template>
        </el-table-column>
        <el-table-column prop="user_name" label="用户" width="110" show-overflow-tooltip />
        <el-table-column label="提示词" min-width="220" show-overflow-tooltip>
          <template #default="{ row }">{{ row.prompt || "未记录" }}</template>
        </el-table-column>
        <el-table-column prop="model" label="模型" width="150" show-overflow-tooltip />
        <el-table-column label="状态" width="90" align="center">
          <template #default="{ row }">
            <el-tag :type="statusMeta(row.status).type" size="small">
              {{ statusMeta(row.status).label }}
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column label="Token 消耗" width="110" align="right">
          <template #default="{ row }">
            <span v-if="row.usage?.total_tokens" class="font-600 text-[--el-color-primary]">
              {{ formatNumber(row.usage.total_tokens) }}
            </span>
            <span v-else class="text-12px text-[--el-text-color-placeholder]">—</span>
          </template>
        </el-table-column>
      </el-table>
      <MiraEmptyState
        v-else
        compact
        variant="generations"
        title="暂无生成记录"
        description="用户在前台登录后发起图片或视频生成任务，将实时汇总于此。"
      >
        <el-button size="small" @click="router.push('/mira/generations')">前往生成记录</el-button>
      </MiraEmptyState>
    </el-card>

    <!-- 模型与令牌概览 -->
    <el-row :gutter="12" class="flex-1">
      <el-col :xs="24" :lg="12" class="mb-12px">
        <el-card shadow="hover" class="rounded-8px h-100%">
          <template #header>
            <div class="flex items-center justify-between">
              <span class="font-600">当前已开放模型</span>
              <el-button link type="primary" @click="router.push('/mira/tokens')">
                配置令牌
              </el-button>
            </div>
          </template>
          <div v-if="uniqueOnlineModels.length" class="flex flex-wrap gap-8px">
            <el-tag v-for="model in uniqueOnlineModels" :key="model" effect="plain" size="default">
              {{ model }}
            </el-tag>
          </div>
          <MiraEmptyState
            v-else
            compact
            variant="tokens"
            title="暂无已开放模型"
            description="请前往令牌管理启用令牌或添加模型。"
          >
            <el-button type="primary" size="small" @click="router.push('/mira/tokens')">
              前往配置令牌
            </el-button>
          </MiraEmptyState>
        </el-card>
      </el-col>

      <el-col :xs="24" :lg="12" class="mb-12px">
        <el-card shadow="hover" class="rounded-8px h-100%">
          <template #header>
            <div class="flex items-center justify-between">
              <span class="font-600">令牌匹配顺序（前 8 项）</span>
              <el-button link type="primary" @click="router.push('/mira/tokens')">
                调整顺序
              </el-button>
            </div>
          </template>
          <el-table v-if="overview.tokens.length" :data="overview.tokens" size="small" border>
            <el-table-column type="index" label="#" width="48" align="center" />
            <el-table-column prop="name" label="令牌名称" min-width="130" show-overflow-tooltip>
              <template #default="{ row }">
                <span class="font-500">{{ row.name }}</span>
                <el-tag v-if="row.needs_key" size="small" type="info" class="ml-6px">
                  待录入
                </el-tag>
              </template>
            </el-table-column>
            <el-table-column label="状态" width="90" align="center">
              <template #default="{ row }">
                <el-tag :type="row.disabled ? 'info' : 'success'" size="small">
                  {{ row.disabled ? "已停用" : "启用中" }}
                </el-tag>
              </template>
            </el-table-column>
            <el-table-column label="开放模型" width="100" align="center">
              <template #default="{ row }">{{ row.models.length }} 个</template>
            </el-table-column>
          </el-table>
          <MiraEmptyState
            v-else
            compact
            variant="tokens"
            title="暂无令牌配置"
            description="添加上游密钥后即可开放生图模型。"
          />
        </el-card>
      </el-col>
    </el-row>
  </div>
</template>

<script setup lang="ts" name="homePage">
import { computed, onMounted, onUnmounted, onActivated, onDeactivated, ref } from "vue";
import { useRouter } from "vue-router";
import MiraEmptyState from "@/components/MiraEmptyState/index.vue";
import {
  getAdminOverview,
  miraAssetUrl,
  type MiraGenerationStats,
  type MiraOverview,
} from "@/api/mira/index.ts";
import { statusMeta } from "@/views/mira/generations/status";
import useUserStore from "@/stores/modules/user.ts";
import logo from "@/assets/images/logo/admin-logo.svg";

const router = useRouter();
const userStore = useUserStore();

const loading = ref(false);
const errorMessage = ref("");
const overview = ref<MiraOverview>({
  tokens: [],
  models: [],
  user_count: 0,
  admin_count: 0,
  disabled_users: 0,
  token_count: 0,
  enabled_tokens: 0,
});

const adminName = computed(() => userStore.user?.name || "管理员");
const activeTokenCount = computed(() => overview.value.enabled_tokens);
const disabledUserCount = computed(() => overview.value.disabled_users);
const recentGenerations = computed(() => overview.value.recent_generations || []);
const genStats = computed<MiraGenerationStats>(
  () =>
    overview.value.stats || {
      total: 0,
      completed: 0,
      failed: 0,
      processing: 0,
      input_tokens: 0,
      output_tokens: 0,
      total_tokens: 0,
    },
);

const uniqueOnlineModels = computed(() => overview.value.models);

const formatNumber = (n: number) => new Intl.NumberFormat("zh-CN").format(n || 0);

const loadOverview = async () => {
  loading.value = true;
  errorMessage.value = "";
  try {
    overview.value = await getAdminOverview();
  } catch (err) {
    errorMessage.value = err instanceof Error ? err.message : "加载后台概览失败，请重试。";
  } finally {
    loading.value = false;
  }
};

let active = true;
onActivated(() => {
  if (!active) void loadOverview();
  active = true;
});
onDeactivated(() => {
  active = false;
});
const handleFocus = () => {
  if (active && !loading.value) void loadOverview();
};

onMounted(() => {
  void loadOverview();
  window.addEventListener("focus", handleFocus);
});

onUnmounted(() => {
  window.removeEventListener("focus", handleFocus);
});
</script>

<style lang="scss" scoped>
.mira-home-page {
  flex: 1 0 auto;
  min-height: 100%;
  display: flex;
  flex-direction: column;
  padding: 12px;
  box-sizing: border-box;

  > .el-card,
  > .el-row,
  > .el-alert {
    flex-shrink: 0;
  }
}

.stat-card {
  height: 100%;
}
</style>
