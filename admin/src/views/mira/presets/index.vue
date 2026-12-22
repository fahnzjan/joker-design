<template>
  <div class="mira-list-page">
    <MiraDataTable
      ref="tableRef"
      storage-key="presets"
      title="提示词预设"
      v-model:query="search.q"
      v-model:status="search.status"
      v-model:sort="search.sort"
      v-model:page="search.page"
      v-model:page-size="search.page_size"
      :server-total="total"
      :data="presets"
      :columns="columnOptions"
      :loading="loading"
      :error="errorMessage"
      :filter-count="search.status ? 1 : 0"
      placeholder="搜索预设"
      search-label="搜索预设名称或提示词内容"
      create-label="新建预设"
      empty-title="暂无提示词预设"
      notice="启用后，预设会显示在创作首页的输入框下方。用户选中预设后可查看说明，说明不会加入生成提示词。"
      @refresh="refresh"
      @create="openEditor()"
      @reset-filters="resetFilters"
    >
      <template #cell-name="{ row }">
        <span class="text-lines" :title="row.name">{{ row.name }}</span>
      </template>
      <template #cell-description="{ row }">
        <span v-if="row.description" class="text-lines" :title="row.description">{{
          row.description
        }}</span>
        <span v-else class="muted">—</span>
      </template>
      <template #cell-prompt="{ row }">
        <button class="prompt-text" :title="row.prompt" @click="openEditor(row)">
          <span class="text-lines">{{ row.prompt }}</span>
        </button>
        <button
          class="copy"
          title="复制提示词"
          aria-label="复制提示词"
          @click="copyPrompt(row.prompt)"
        >
          <CopyIcon />
        </button>
      </template>
      <template #cell-enabled="{ row }">
        <el-switch
          :model-value="!row.disabled"
          :loading="togglingId === row.id"
          :aria-label="'启用预设 ' + row.name"
          @change="handleToggleStatus(row, Boolean($event))"
        />
      </template>
      <template #actions="{ row }">
        <button @click="openEditor(row)">编辑</button>
        <button class="danger" @click="handleDelete(row)">删除</button>
      </template>
    </MiraDataTable>

    <!-- 新建 / 编辑提示词预设弹窗 -->
    <el-dialog
      v-model="dialogVisible"
      :title="editingPreset ? '编辑提示词预设' : '新建提示词预设'"
      width="min(620px, 94vw)"
      align-center
      append-to-body
      :show-close="!submitting"
      :close-on-press-escape="!submitting"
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
        <el-form-item label="预设名称" prop="name">
          <el-input v-model="form.name" maxlength="60" placeholder="例如：日落电影感" />
        </el-form-item>

        <el-form-item label="预设说明（可选）" prop="description">
          <el-input
            v-model="form.description"
            type="textarea"
            :rows="2"
            maxlength="200"
            show-word-limit
            placeholder="介绍适用场景、参考图要求或注意事项，用户选中后可见"
          />
        </el-form-item>

        <el-form-item label="提示词内容" prop="prompt">
          <el-input
            v-model="form.prompt"
            type="textarea"
            :rows="5"
            maxlength="4000"
            show-word-limit
            placeholder="填写生成时使用的提示词，可描述画风、光影、构图和材质…"
          />
        </el-form-item>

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

<script setup lang="ts" name="miraPresetsPage">
import { reactive, ref, watch } from "vue";
import { usePagedQuery } from "@/components/MiraDataTable/usePagedQuery";
import { ElMessageBox, type FormInstance, type FormRules } from "element-plus";
import { CopyIcon } from "@/icons";
import MiraDataTable from "@/components/MiraDataTable/index.vue";
import type { MiraField } from "@/components/MiraDataTable/useMiraTable";
import {
  getAdminPresets,
  removeAdminPreset,
  saveAdminPreset,
  type MiraListQuery,
  type MiraPromptPreset,
  type PresetContent,
} from "@/api/mira/index.ts";
import { koiMsgSuccess, koiMsgWarning } from "@/utils/koi.ts";

const tableRef = ref<{ resetPage: () => void } | null>(null);

const columnOptions: MiraField[] = [
  { key: "name", label: "预设名称", width: 200 },
  { key: "description", label: "预设说明", width: 248 },
  { key: "prompt", label: "提示词内容", width: 320, stretch: true },
  { key: "enabled", label: "启用状态", width: 96, align: "center" },
];

const presets = ref<MiraPromptPreset[]>([]);
const togglingId = ref("");

const search = reactive<MiraListQuery>({
  page: 1,
  page_size: 20,
  q: "",
  status: "",
  sort: "default",
});
const resetFilters = (clearSearch = false) => {
  if (clearSearch) search.q = "";
  search.status = "";
  tableRef.value?.resetPage();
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
  getAdminPresets,
  (result) => {
    presets.value = result.presets;
  },
  () => !dialogVisible.value,
);

const editingPreset = ref<MiraPromptPreset>();
const submitting = ref(false);
const dialogError = ref("");
const formRef = ref<FormInstance>();

const form = reactive({ name: "", prompt: "", description: "" });

const formRules: FormRules = {
  name: [
    { required: true, whitespace: true, message: "请输入预设名称", trigger: "blur" },
    { max: 60, message: "预设名称最多 60 字", trigger: "blur" },
  ],
  prompt: [
    { required: true, whitespace: true, message: "请输入提示词内容", trigger: "blur" },
    { max: 4000, message: "提示词最多 4000 字", trigger: "blur" },
  ],
};

const openEditor = (item?: MiraPromptPreset) => {
  editingPreset.value = item;
  form.name = item?.name ?? "";
  form.prompt = item?.prompt ?? "";
  form.description = item?.description ?? "";
  dialogError.value = "";
  dialogVisible.value = true;
};

// 更新接口会整条覆盖，保留旧预设的配置，时间戳由服务端维护。
const updatePreset = (item: MiraPromptPreset, changes: PresetContent | { disabled: boolean }) => {
  const { id, name, prompt, category, mode, description, ratio, model, sort, disabled } = item;
  return saveAdminPreset({
    id,
    name,
    prompt,
    category,
    mode,
    description,
    ratio,
    model,
    sort,
    disabled,
    ...changes,
  });
};

const handleSave = async () => {
  if (!formRef.value || submitting.value) return;
  submitting.value = true;
  dialogError.value = "";
  try {
    const valid = await formRef.value.validate().catch(() => false);
    if (!valid) return;
    const content = {
      name: form.name.trim(),
      prompt: form.prompt.trim(),
      description: form.description.trim(),
    };
    if (editingPreset.value) {
      await updatePreset(editingPreset.value, content);
    } else {
      await saveAdminPreset(content);
      resetFilters(true);
    }
    koiMsgSuccess(editingPreset.value ? "提示词预设已更新" : "提示词预设已创建");
    dialogVisible.value = false;
    refresh();
  } catch (err) {
    dialogError.value = err instanceof Error ? err.message : "保存提示词预设失败，请重试。";
  } finally {
    submitting.value = false;
  }
};

const handleToggleStatus = async (item: MiraPromptPreset, enabled: boolean) => {
  if (togglingId.value) return;
  togglingId.value = item.id;
  try {
    await updatePreset(item, { disabled: !enabled });
    koiMsgSuccess(enabled ? "预设已启用" : "预设已停用");
    refresh();
  } catch (err) {
    koiMsgWarning(err instanceof Error ? err.message : "状态更新失败，请重试。");
  } finally {
    togglingId.value = "";
  }
};

const handleDelete = async (item: MiraPromptPreset) => {
  try {
    await ElMessageBox.confirm(`确定删除提示词预设「${item.name}」吗？`, "删除预设", {
      type: "warning",
      confirmButtonText: "确认删除",
      cancelButtonText: "取消",
    });
  } catch {
    return;
  }
  try {
    await removeAdminPreset(item.id);
    koiMsgSuccess("提示词预设已删除");
    refresh();
  } catch (err) {
    koiMsgWarning(err instanceof Error ? err.message : "删除失败，请重试。");
  }
};

const copyPrompt = async (text: string) => {
  try {
    await navigator.clipboard.writeText(text);
    koiMsgSuccess("提示词已复制");
  } catch {
    koiMsgWarning("复制失败，请进入编辑弹窗手动复制");
  }
};
</script>
