<template>
  <div class="mira-list-page">
    <MiraDataTable
      ref="tableRef"
      storage-key="users"
      title="用户管理"
      v-model:page="search.page"
      v-model:page-size="search.page_size"
      :server-total="total"
      v-model:query="search.q"
      v-model:sort="search.sort"
      v-model:status="search.status"
      :data="users"
      :columns="columnOptions"
      :loading="loading"
      :error="errorMessage"
      :filter-count="[search.role, search.status].filter(Boolean).length"
      placeholder="搜索用户名"
      search-label="搜索用户名"
      create-label="创建用户"
      empty-title="暂无用户记录"
      :action-width="narrow ? 68 : 172"
      notice="停用账号或重设密码会立即终止该用户的全部前台登录会话，历史生成记录会保留。管理员账号受保护，不可在此停用或修改。"
      @refresh="refresh"
      @create="openEditor()"
      @reset-filters="resetFilters"
    >
      <template #filters>
        <label
          >角色
          <el-select
            v-model="search.role"
            aria-label="角色"
            placeholder="全部角色"
            clearable
            value-on-clear=""
            @change="resetPage"
          >
            <el-option label="管理员" value="admin" />
            <el-option label="普通用户" value="member" />
          </el-select>
        </label>
      </template>
      <template #cell-name="{ row }">
        <div class="person" :title="row.name">
          <span class="avatar">{{ row.name.slice(0, 1).toUpperCase() }}</span>
          <span class="truncate">{{ row.name }}</span>
        </div>
      </template>
      <template #cell-role="{ row }">
        <span class="pill" :class="row.admin ? 'purple' : 'blue'">{{
          row.admin ? "管理员" : "普通用户"
        }}</span>
      </template>
      <template #cell-scope="{ row }">
        <span class="text-lines" :title="scopeText(row)">{{ scopeText(row) }}</span>
      </template>
      <template #actions="{ row }">
        <span v-if="row.admin" class="muted">{{ narrow ? "受保护" : "受保护账号" }}</span>
        <el-dropdown v-else-if="narrow" trigger="click">
          <button :aria-label="row.name + ' 的操作'">更多</button>
          <template #dropdown>
            <el-dropdown-menu>
              <el-dropdown-item @click="showRecords(row)">生成记录</el-dropdown-item>
              <el-dropdown-item @click="openEditor(row)">编辑</el-dropdown-item>
              <el-dropdown-item :disabled="togglingId === row.id" @click="handleQuickToggle(row)">
                {{ row.disabled ? "启用" : "停用" }}
              </el-dropdown-item>
            </el-dropdown-menu>
          </template>
        </el-dropdown>
        <template v-else>
          <button @click="showRecords(row)">生成记录</button>
          <button @click="openEditor(row)">编辑</button>
          <button
            :class="{ danger: !row.disabled }"
            :disabled="togglingId === row.id"
            @click="handleQuickToggle(row)"
          >
            {{ row.disabled ? "启用" : "停用" }}
          </button>
        </template>
      </template>
    </MiraDataTable>

    <!-- 创建 / 编辑用户弹窗 -->
    <el-dialog
      v-model="dialogVisible"
      :title="editingId ? '编辑用户' : '创建用户'"
      width="min(460px, 94vw)"
      align-center
      :close-on-click-modal="false"
      destroy-on-close
    >
      <el-form
        ref="formRef"
        :model="form"
        :rules="formRules"
        label-position="top"
        :disabled="submitting"
        @submit.prevent="handleSave"
      >
        <el-form-item label="用户名" prop="name">
          <el-input
            v-model="form.name"
            maxlength="40"
            autocomplete="off"
            placeholder="1–40 个字符"
          />
        </el-form-item>

        <el-form-item :label="editingId ? '重设密码' : '登录密码'" prop="password">
          <el-input
            v-model="form.password"
            type="password"
            show-password
            autocomplete="new-password"
            :placeholder="editingId ? '留空则保留原密码（重设需至少 10 位）' : '至少 10 位字符'"
          />
        </el-form-item>

        <el-form-item label="账号状态">
          <el-switch v-model="form.enabled" active-text="启用账号" inactive-text="停用账号" />
        </el-form-item>

        <el-alert
          v-if="impactNotice"
          :title="impactNotice"
          type="warning"
          show-icon
          :closable="false"
          class="mb-12px"
        />

        <el-alert
          v-if="dialogError"
          :title="dialogError"
          type="error"
          show-icon
          :closable="false"
        />
      </el-form>

      <template #footer>
        <el-button :disabled="submitting" @click="dialogVisible = false">取消</el-button>
        <el-button type="primary" :loading="submitting" @click="handleSave">保存</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<script setup lang="ts" name="miraUsersPage">
import { computed, reactive, ref, watch } from "vue";
import { usePagedQuery } from "@/components/MiraDataTable/usePagedQuery";
import { useRouter } from "vue-router";
import { ElMessageBox, type FormInstance, type FormRules } from "element-plus";
import { useMediaQuery } from "@vueuse/core";
import MiraDataTable from "@/components/MiraDataTable/index.vue";
import type { MiraField } from "@/components/MiraDataTable/useMiraTable";
import {
  getAdminUsers,
  type MiraListQuery,
  saveAdminUser,
  type MiraUser,
} from "@/api/mira/index.ts";
import { koiMsgSuccess, koiMsgWarning } from "@/utils/koi.ts";

const router = useRouter();
const narrow = useMediaQuery("(max-width: 640px)");
const showRecords = (row: MiraUser) =>
  router.push({ path: "/mira/generations", query: { user_id: row.id } });
const scopeText = (row: MiraUser) =>
  row.admin
    ? "受保护管理员账号，仅用于后台管理"
    : row.disabled
      ? "已禁止登录，活跃会话已失效"
      : "可在创作前台正常登录并使用在线模型";
const tableRef = ref<{ resetPage: () => void } | null>(null);

const columnOptions: MiraField[] = [
  { key: "name", label: "用户名", width: 240 },
  { key: "role", label: "角色", width: 112, align: "center" },
  { key: "status", label: "状态", width: 100, align: "center" },
  { key: "scope", label: "操作权限说明", width: 280, stretch: true },
];

const togglingId = ref("");
const users = ref<MiraUser[]>([]);

const search = reactive<MiraListQuery>({
  page: 1,
  page_size: 20,
  q: "",
  status: "",
  sort: "default",
  role: "",
});

const resetPage = () => {
  tableRef.value?.resetPage();
};

const resetFilters = (clearSearch = false) => {
  if (clearSearch) search.q = "";
  search.role = "";
  search.status = "";
  resetPage();
};

const dialogVisible = ref(false);
watch(
  () => [search.q, search.status, search.role, search.sort, search.page_size],
  () => {
    search.page = 1;
  },
);

const { total, loading, errorMessage, refresh } = usePagedQuery(
  () => ({ ...search }),
  getAdminUsers,
  (result) => {
    users.value = result.users;
  },
  () => !dialogVisible.value,
);

const editingId = ref<string | undefined>(undefined);
const submitting = ref(false);
const dialogError = ref("");
const formRef = ref<FormInstance>();

const form = reactive({
  name: "",
  password: "",
  enabled: true,
});

const impactNotice = computed(() => {
  if (!editingId.value) return "";
  const reasons: string[] = [];
  if (!form.enabled) reasons.push("停用账号将立即注销该用户所有活跃会话并禁止再次登录");
  if (form.password.trim()) reasons.push("重设密码将立即注销该用户现有会话，需使用新密码重新登录");
  if (!reasons.length) return "";
  return `${reasons.join("；")}；历史生成记录仍会保留在「生成记录」中。`;
});

const formRules = computed<FormRules>(() => ({
  name: [
    { required: true, message: "请输入用户名", trigger: "blur" },
    { max: 40, message: "用户名限 1–40 字", trigger: "blur" },
  ],
  password: [
    {
      validator: (_rule, value: string, callback) => {
        if (!editingId.value && (!value || value.length < 10)) {
          callback(new Error("密码至少 10 位"));
          return;
        }
        if (editingId.value && value && value.length < 10) {
          callback(new Error("重设密码至少 10 位"));
          return;
        }
        callback();
      },
      trigger: "blur",
    },
  ],
}));

const openEditor = (item?: MiraUser) => {
  editingId.value = item?.id;
  form.name = item?.name || "";
  form.password = "";
  form.enabled = item ? !item.disabled : true;
  dialogError.value = "";
  dialogVisible.value = true;
};

const handleSave = async () => {
  if (!formRef.value || submitting.value) return;
  const valid = await formRef.value.validate().catch(() => false);
  if (!valid) return;

  submitting.value = true;
  dialogError.value = "";
  try {
    await saveAdminUser({
      id: editingId.value,
      name: form.name.trim(),
      password: form.password,
      disabled: !form.enabled,
    });
    koiMsgSuccess(editingId.value ? "用户信息已更新" : "用户创建成功");
    dialogVisible.value = false;
    refresh();
  } catch (err) {
    dialogError.value = err instanceof Error ? err.message : "保存用户失败，请重试。";
  } finally {
    submitting.value = false;
  }
};

const handleQuickToggle = async (item: MiraUser) => {
  if (item.admin || togglingId.value) return;
  const nextDisabled = !item.disabled;
  try {
    await ElMessageBox.confirm(
      nextDisabled
        ? `停用用户「${item.name}」后将立即强制下线其所有登录会话并禁止登录，历史生成记录不受影响。确定继续吗？`
        : `重新启用用户「${item.name}」后，该账号可使用原密码登录创作前台。确定继续吗？`,
      nextDisabled ? "确认停用用户" : "确认启用用户",
      {
        type: nextDisabled ? "warning" : "info",
        confirmButtonText: nextDisabled ? "确认停用" : "确认启用",
        cancelButtonText: "取消",
      },
    );
  } catch {
    return;
  }

  togglingId.value = item.id;
  try {
    await saveAdminUser({
      id: item.id,
      name: item.name,
      password: "",
      disabled: nextDisabled,
    });
    koiMsgSuccess(nextDisabled ? "用户已停用并终止活跃会话" : "用户已重新启用");
    refresh();
  } catch (err) {
    koiMsgWarning(err instanceof Error ? err.message : "更新用户状态失败，请重试。");
  } finally {
    togglingId.value = "";
  }
};
</script>
