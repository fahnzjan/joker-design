<template>
  <div class="mira-list-page">
    <MiraDataTable
      ref="tableRef"
      storage-key="tokens"
      title="令牌管理"
      v-model:page="search.page"
      v-model:page-size="search.page_size"
      :server-total="total"
      v-model:query="search.q"
      v-model:sort="search.sort"
      v-model:status="search.status"
      :data="tokens"
      :columns="columnOptions"
      :loading="loading"
      :error="errorMessage"
      :filter-count="search.status ? 1 : 0"
      placeholder="搜索令牌"
      search-label="搜索令牌名称或模型 ID"
      create-label="添加令牌"
      empty-title="暂无 API 令牌"
      :hint="`已开放 ${onlineModelCount} 个在线模型`"
      notice="排序只影响前台显示顺序。同名模型按令牌区分，停用、删除或更换密钥会导致已提交的异步任务无法继续查询。"
      @refresh="refresh"
      @create="openEditor()"
      @reset-filters="resetFilters"
    >
      <template #cell-priority="{ row }">
        <div class="priority">
          <span>#{{ row.priority }}</span>
          <button
            v-for="delta in steps"
            :key="delta"
            :aria-label="delta < 0 ? '上移优先级' : '下移优先级'"
            :title="orderHint || (delta < 0 ? '上移优先级' : '下移优先级')"
            :disabled="
              !!orderHint ||
              loading ||
              reordering ||
              row.priority + delta < 1 ||
              row.priority + delta > total
            "
            @click="moveToken(row, delta)"
          >
            <Top v-if="delta < 0" /><Bottom v-else />
          </button>
        </div>
      </template>
      <template #cell-name="{ row }">
        <div class="person">
          <span class="truncate" :title="row.name">{{ row.name }}</span>
          <span v-if="row.needs_key" class="pill info">未保存密钥</span>
        </div>
      </template>
      <template #cell-models="{ row }">
        <button
          v-if="row.models.length"
          class="model-list"
          :title="modelList(row)"
          @click="openEditor(row)"
        >
          <span class="text-lines">{{ modelList(row) }}</span>
        </button>
        <span v-else class="muted">暂无模型</span>
      </template>
      <template #actions="{ row }">
        <button @click="openEditor(row)">编辑</button>
        <button class="danger" @click="handleDelete(row)">删除</button>
      </template>
    </MiraDataTable>

    <el-drawer
      class="mira-token-drawer"
      append-to-body
      direction="rtl"
      v-model="drawerVisible"
      :title="editingId ? '编辑令牌' : '添加令牌'"
      size="760px"
      :show-close="!submitting"
      :close-on-press-escape="!submitting"
      :close-on-click-modal="false"
      @closed="form.key = ''"
      destroy-on-close
    >
      <el-form
        ref="formRef"
        class="token-editor"
        :model="form"
        :rules="formRules"
        label-position="top"
        :disabled="submitting"
        @submit.prevent="handleSave"
      >
        <div class="token-basics">
          <el-form-item label="令牌名称" prop="name">
            <el-input
              v-model="form.name"
              maxlength="40"
              autocomplete="off"
              placeholder="获取模型后自动命名"
            />
          </el-form-item>
          <el-form-item label="API 令牌" prop="key" class="credential">
            <div v-if="editingId && !editingKey" class="key-state">
              <span>{{ hasStoredKey ? "已保存，自动沿用" : "未保存密钥" }}</span>
              <el-button link type="primary" @click="editingKey = true">{{
                hasStoredKey ? "更换" : "录入"
              }}</el-button>
            </div>
            <div v-else class="key-state">
              <el-input
                v-model="form.key"
                type="password"
                autocomplete="new-password"
                @paste="onKeyPaste"
                @change="discoverEnteredKey"
                @keydown.enter.prevent="discoverEnteredKey"
                :placeholder="hasStoredKey ? '留空沿用已保存的密钥' : '粘贴后自动获取模型'"
              />
              <el-button v-if="editingId" link @click="cancelKeyEdit">取消</el-button>
            </div>
          </el-form-item>
          <el-form-item label="启用令牌" class="availability">
            <el-switch
              v-model="form.enabled"
              :disabled="!!editingId && !canDiscover"
              aria-label="启用令牌"
            />
          </el-form-item>
          <p
            v-if="hasStoredKey && ((wasEnabled && !form.enabled) || form.key.trim())"
            class="token-warning"
          >
            停用令牌或更换密钥后，已提交的异步任务将无法继续查询。
          </p>
        </div>

        <section class="inventory" aria-label="模型与能力">
          <header>
            <h3>模型与能力 <small>已勾选 {{ selectedCount }} / {{ displayed.length }}</small></h3>
            <el-button
              v-if="canDiscover"
              link
              type="primary"
              :icon="Refresh"
              :loading="discovering"
              @click="handleDiscover"
              >{{ discovering ? "正在获取" : "刷新模型" }}</el-button
            >
          </header>
          <p v-if="lookupError" class="lookup-error" role="status">{{ lookupError }}</p>
          <p v-if="inventory && missingCount" class="lookup-error" role="status">
            本次返回 {{ displayed.length - missingCount }} 个模型，另有
            {{ missingCount }} 个未返回，已保留原记录。
          </p>
          <el-input
            v-if="displayed.length > 6"
            v-model="modelSearch"
            :prefix-icon="Search"
            clearable
            placeholder="搜索模型名称"
            aria-label="搜索模型名称"
          />
          <div v-if="!visibleModels.length" class="empty" role="status">
            {{
              displayed.length
                ? "没有匹配的模型"
                : discovering
                  ? "正在读取模型与参数…"
                  : inventory
                    ? "此令牌未返回模型"
                    : canDiscover
                      ? "等待获取模型"
                      : "录入令牌后将在这里显示模型及支持的参数"
            }}
          </div>
          <article v-for="model in visibleModels" :key="model.id">
            <div class="model-heading">
              <strong>{{ model.id }}</strong>
              <span
                v-for="mode in model.modes"
                :key="mode"
                class="mode"
                :class="{
                  video: mode === '视频生成',
                  unknown: ['其他模型', '用途待确认'].includes(mode),
                }"
                >{{ mode }}</span
              >
              <span v-if="model.missing" class="missing">本次未返回</span>
              <el-checkbox
                class="access"
                :aria-label="'开放使用 ' + model.id"
                :model-value="model.checked"
                :disabled="!model.available || submitting"
                @change="setModelAccess(model.id, !!$event)"
                >{{ model.supported ? "开放使用" : "暂未接入" }}</el-checkbox
              >
            </div>
            <el-button
              v-if="model.editable"
              link
              type="primary"
              :disabled="discovering || submitting"
              @click="openProtocol(model.id)"
              >{{ edits.has(model.id) ? "配置已修改" : "生成配置" }}</el-button
            >
            <dl v-if="model.primary.length">
              <template v-for="field in model.primary" :key="field.name">
                <dt>{{ field.label }}</dt>
                <dd>{{ field.detail || "支持" }}</dd>
              </template>
            </dl>
            <p v-if="model.note" class="muted">{{ model.note }}</p>
            <p v-if="model.summary.length" class="summary">
              <span>生成选项</span>{{ model.summary.join(" · ") }}
            </p>
            <details v-if="model.more.length">
              <summary>
                {{ model.primary.length ? "更多参数" : "支持的参数" }} · {{ model.more.length }}
              </summary>
              <dl>
                <template v-for="field in model.more" :key="field.name">
                  <dt>{{ field.label }}</dt>
                  <dd>{{ field.detail || "支持" }}</dd>
                </template>
              </dl>
            </details>
            <a
              v-if="model.listing"
              :href="'https://subrouter.ai/models/' + model.listing"
              target="_blank"
              rel="noopener noreferrer"
              >商家说明 ↗</a
            >
          </article>
        </section>
      </el-form>

      <template #footer>
        <el-alert
          v-if="drawerError"
          class="save-error"
          :title="drawerError"
          type="error"
          show-icon
          :closable="false"
        />
        <div class="drawer-actions">
          <div>
            <el-button
              v-if="editingId"
              type="danger"
              plain
              :disabled="submitting"
              @click="handleDeleteCurrent"
            >
              删除令牌
            </el-button>
          </div>
          <div class="flex gap-8px">
            <el-button :disabled="submitting" @click="drawerVisible = false">取消</el-button>
            <el-button
              type="primary"
              :loading="submitting"
              :disabled="discovering"
              @click="handleSave"
              >保存</el-button
            >
          </div>
        </div>
      </template>
    </el-drawer>
    <el-dialog
      :model-value="!!draft"
      title="生成配置"
      width="min(660px, 96vw)"
      append-to-body
      destroy-on-close
      :close-on-click-modal="false"
      @close="draft = undefined"
    >
      <CapabilityEditor
        v-if="draft"
        :key="editorVersion"
        ref="capabilityEditor"
        :model="draft"
        :video-routes="videoRoutes"
        :suggestions="suggestions"
        :listing="draftRow?.info?.listing"
        :merchant="draftRow?.info?.provider"
        :token-name="form.name"
        :prefilled="prefilledListing"
        @apply="applySuggestion"
      />
      <template #footer>
        <el-alert
          v-if="protocolError"
          class="save-error"
          :title="protocolError"
          type="error"
          :closable="false"
        />
        <div class="drawer-actions">
          <span>应用后，保存令牌才会生效。</span>
          <div>
            <el-button @click="draft = undefined">取消</el-button>
            <el-button type="primary" @click="applyProtocol">应用配置</el-button>
          </div>
        </div>
      </template>
    </el-dialog>
  </div>
</template>

<script setup lang="ts" name="miraTokensPage">
import { computed, onBeforeUnmount, reactive, ref, watch } from "vue";
import CapabilityEditor from "./CapabilityEditor.vue";
import { ruleIssues, protocolIssue } from "./rule-issues";
import {
  modelModes,
  modelDetails,
  hasProtocol,
  publicationModels,
  refreshInventory,
  videoPrefill,
  type InventoryRow,
} from "./inventory";
import { usePagedQuery } from "@/components/MiraDataTable/usePagedQuery";
import { ElMessageBox, type FormInstance, type FormRules } from "element-plus";
import { Top, Bottom, Refresh, Search } from "@/icons";
import MiraDataTable from "@/components/MiraDataTable/index.vue";
import type { MiraField } from "@/components/MiraDataTable/useMiraTable";
import {
  discoverAdminModels,
  getAdminTokens,
  type MiraListQuery,
  removeAdminToken,
  moveAdminToken,
  type RankedToken,
  saveAdminToken,
  type MiraModel,
  type ModelPreset,
  type VideoRoute,
  type MiraToken,
} from "@/api/mira/index.ts";
import { koiMsgSuccess, koiMsgWarning } from "@/utils/koi.ts";

const tableRef = ref<{ resetPage: () => void } | null>(null);

const columnOptions: MiraField[] = [
  { key: "priority", label: "显示顺序", width: 116, align: "center" },
  { key: "name", label: "令牌名称", width: 224 },
  { key: "status", label: "状态", width: 100, align: "center" },
  { key: "models", label: "模型与能力", width: 340, stretch: true },
];

const reordering = ref(false);
const steps = [-1, 1] as const;
const tokens = ref<RankedToken[]>([]);

const search = reactive<MiraListQuery>({
  page: 1,
  page_size: 20,
  q: "",
  status: "",
  sort: "default",
});

const hasActiveFilters = computed(() => Boolean(search.q.trim() || search.status));

const orderHint = computed(() => {
  if (hasActiveFilters.value) return "请先清除搜索与筛选再调整匹配顺序";
  return search.sort === "default" ? "" : "请先恢复默认顺序再调整显示顺序";
});

const onlineModelCount = ref(0);
const videoRoutes = ref<VideoRoute[]>([]);
const supportsAccess = ref(false);

const modelList = (row: MiraToken) =>
  row.models
    .map(
      (model) =>
        model.id +
        "（" +
        modelModes(model).join(" / ") +
        (model.disabled ? " · 未开放" : "") +
        "）",
    )
    .join("、");

const resetPage = () => {
  tableRef.value?.resetPage();
};

const resetFilters = (clearSearch = false) => {
  if (clearSearch) search.q = "";
  search.status = "";
  resetPage();
};

const moveToken = async (row: RankedToken, delta: -1 | 1) => {
  if (loading.value || reordering.value || orderHint.value) return;
  reordering.value = true;
  try {
    await moveAdminToken(row.id, row.priority, delta);
    const target = row.priority + delta;
    search.page = Math.ceil(target / search.page_size);
    koiMsgSuccess(`已调整「${row.name}」显示顺序为 #${target}`);
  } catch (err) {
    koiMsgWarning(err instanceof Error ? err.message : "调整优先级失败，请重试。");
  } finally {
    reordering.value = false;
    refresh();
  }
};

// Drawer state
const drawerVisible = ref(false);
watch(
  () => [search.q, search.status, search.role, search.sort, search.page_size],
  () => {
    search.page = 1;
  },
);

const { total, loading, errorMessage, refresh } = usePagedQuery(
  () => ({ ...search }),
  getAdminTokens,
  (result) => {
    tokens.value = result.tokens;
    onlineModelCount.value = result.online_models;
    videoRoutes.value = result.video_routes || [];
    supportsAccess.value = !!result.model_access;
  },
  () => !drawerVisible.value,
);

const editingId = ref<string | undefined>(undefined);
const hasStoredKey = ref(false);
const editingKey = ref(false);
const wasEnabled = ref(false);
const submitting = ref(false);
const discovering = ref(false);
const drawerError = ref("");
const formRef = ref<FormInstance>();
const form = reactive({ name: "", key: "", enabled: true });
const original = ref<MiraModel[]>([]);
const inventory = ref<InventoryRow[] | null>(null);
const access = ref(new Map<string, boolean>());
const edits = ref(new Map<string, MiraModel>());
const draft = ref<MiraModel>();
const prefilledListing = ref<string>();
const editorVersion = ref(0);
const capabilityEditor = ref<{ reveal: (index: number) => void }>();
const protocolError = ref("");
const draftRow = computed(() => displayed.value.find((m) => m.id === draft.value?.id));
const suggestions = computed(() => {
  const row = draftRow.value;
  if (!row || row.missing || row.previousInfo) return [];
  const choices = [...(row.suggestions || [])];
  if (row.info?.listing && (row.profile?.provider || row.video_profile)) {
    const { id, profile, video_route, video_profile, supported_endpoint_types } = row;
    choices.push({
      listing: String(row.info.listing),
      provider: profile?.provider || video_profile!.provider,
      model: { id, profile, video_route, video_profile, supported_endpoint_types },
    });
  }
  const allowed = original.value.find((m) => m.id === row.id)?.supported_endpoint_types;
  return choices.filter(
    (c) =>
      c.model.id === row.id &&
      (!allowed?.length || c.model.supported_endpoint_types?.every((t) => allowed.includes(t))),
  );
});
function openProtocol(id: string) {
  const current = accessById.value.get(id);
  if (!current) return;
  const copy: MiraModel = JSON.parse(JSON.stringify(current));
  const row = displayed.value.find((m) => m.id === id);
  if (!copy.supported_endpoint_types?.length && row?.info?.types?.length) {
    const routes = row.info.types.filter((t) =>
      ["image-generation", "image-edit", "openai-video"].includes(t),
    );
    if (routes.length) copy.supported_endpoint_types = routes;
  }
  const legacy = videoRoutes.value.find((v) => v.model === id && v.listing === copy.video_route);
  if (legacy && !copy.video_profile) copy.video_profile = JSON.parse(JSON.stringify(legacy));
  draft.value = copy;
  const prefill =
    row?.info?.ambiguous && !edits.value.has(id)
      ? videoPrefill(copy, suggestions.value, form.name)
      : undefined;
  prefilledListing.value = prefill?.listing;
  if (prefill) {
    draft.value.video_route = prefill.listing;
    draft.value.video_profile = prefill;
  }
  editorVersion.value++;
  protocolError.value = "";
}
function applySuggestion({ model }: ModelPreset) {
  if (!draft.value || model.id !== draft.value.id) return;
  const copy: MiraModel = JSON.parse(JSON.stringify(model));
  // Explicit empty settings clear the previous binding on the server.
  if (draft.value.profile && !copy.profile) copy.profile = { provider: "", rules: [] };
  if (draft.value.video_route && !copy.video_route) copy.video_route = "off";
  prefilledListing.value = undefined;
  draft.value = copy;
  editorVersion.value++;
  protocolError.value = "";
}
function applyProtocol() {
  if (!draft.value) return;
  const issues = ruleIssues(draft.value);
  const index = issues.findIndex(Boolean);
  protocolError.value = issues[index] || protocolIssue(draft.value);
  if (index >= 0) capabilityEditor.value?.reveal(index);
  if (protocolError.value) return;
  edits.value.set(draft.value.id, draft.value);
  draft.value = undefined;
}
const modelSearch = ref("");
const lookupError = ref("");
const displayed = computed<InventoryRow[]>(
  () => inventory.value ?? (form.key.trim() ? [] : refreshInventory([], original.value)),
);
const missingCount = computed(() => displayed.value.filter((m) => m.missing).length);
const pendingModels = computed(() =>
  publicationModels(
    original.value,
    inventory.value ?? [],
    videoRoutes.value,
    access.value,
    edits.value,
  ),
);
const accessById = computed(() => new Map(pendingModels.value.map((m) => [m.id, m])));
const selectedCount = computed(
  () =>
    displayed.value.filter((item) => {
      const m = accessById.value.get(item.id);
      return m && !m.disabled && hasProtocol(m, videoRoutes.value);
    }).length,
);
function setModelAccess(id: string, enabled: boolean) {
  access.value.set(id, enabled);
}
const visibleModels = computed(() => {
  const query = modelSearch.value.trim().toLowerCase();
  const saved = new Map(original.value.map((m) => [m.id, m]));
  return displayed.value
    .filter((m) => m.id.toLowerCase().includes(query))
    .map((m) => {
      const old = saved.get(m.id);
      const current = accessById.value.get(m.id);
      const supported = !!current && hasProtocol(current, videoRoutes.value);
      const available =
        supported &&
        (!m.missing || (!!old && !old.disabled && hasProtocol(old, videoRoutes.value)));
      const details = modelDetails(m, videoRoutes.value, current);
      const editable =
        !m.missing &&
        (supported ||
          !!m.suggestions?.length ||
          details.modes.some((mode) => !["其他模型", "用途待确认"].includes(mode)));
      if (m.previousInfo) details.note = "商家资料暂未更新，显示上次获取的参数";
      else if (m.info?.incomplete) details.note = "商家资料暂未获取完整";
      return {
        ...details,
        editable,
        supported,
        available,
        missing: m.missing,
        checked: supported && !current?.disabled,
      };
    });
});
const canDiscover = computed(() => hasStoredKey.value || !!form.key.trim());
const formRules = computed<FormRules>(() => ({
  name: [
    { required: true, message: "请输入令牌名称", trigger: "blur" },
    { max: 40, message: "令牌名称最多 40 个字符", trigger: "blur" },
  ],
  key: !editingId.value
    ? [{ required: true, whitespace: true, message: "请输入上游 API 令牌", trigger: "blur" }]
    : [],
}));

const openEditor = (item?: MiraToken) => {
  resetDiscovery();
  editingId.value = item?.id;
  hasStoredKey.value = !!item && !item.needs_key;
  editingKey.value = false;
  wasEnabled.value = hasStoredKey.value && !item?.disabled;
  form.name = item?.name || "";
  form.key = "";
  form.enabled = item ? wasEnabled.value : true;
  original.value = item?.models ?? [];
  drawerError.value = "";
  drawerVisible.value = true;
  if (hasStoredKey.value) void handleDiscover();
};

let request: AbortController | undefined;
let attempted = false;
let pasteTimer: ReturnType<typeof setTimeout> | undefined;

function resetDiscovery() {
  request?.abort();
  request = undefined;
  discovering.value = attempted = false;
  inventory.value = null;
  access.value.clear();
  edits.value.clear();
  draft.value = undefined;
  lookupError.value = "";
  modelSearch.value = "";
}

function cancelKeyEdit() {
  clearTimeout(pasteTimer);
  form.key = "";
  editingKey.value = false;
  drawerError.value = "";
}

watch(
  () => form.key,
  () => {
    resetDiscovery();
    if (editingId.value && !canDiscover.value) form.enabled = false;
  },
  { flush: "sync" },
);
watch(
  drawerVisible,
  (open) => {
    if (!open) {
      clearTimeout(pasteTimer);
      resetDiscovery();
    }
  },
  { flush: "sync" },
);
onBeforeUnmount(() => {
  clearTimeout(pasteTimer);
  request?.abort();
});

function onKeyPaste() {
  // Wait for the input event. Never read the clipboard or submit each keystroke.
  clearTimeout(pasteTimer);
  pasteTimer = setTimeout(discoverEnteredKey, 0);
}

function discoverEnteredKey() {
  if (!attempted && form.key.trim() && drawerVisible.value) void handleDiscover();
}

const handleDiscover = async () => {
  if (discovering.value || submitting.value || !canDiscover.value) return;
  const controller = new AbortController();
  request = controller;
  attempted = true;
  lookupError.value = "";
  discovering.value = true;
  drawerError.value = "";
  try {
    const list = await discoverAdminModels(
      { id: editingId.value, key: form.key.trim() || undefined },
      controller.signal,
    );
    if (controller.signal.aborted || !drawerVisible.value) return;
    inventory.value = refreshInventory(displayed.value, list);
    if (inventory.value.length <= 6) modelSearch.value = "";
    if (!form.name.trim()) {
      form.name = "模型通道 " + new Date().toISOString().slice(0, 19).replace("T", " ");
      formRef.value?.clearValidate("name");
    }
  } catch (error) {
    if (controller.signal.aborted) return;
    const reason =
      error instanceof Error && !(error instanceof TypeError)
        ? error.message
        : "无法读取模型清单，请检查后台连接。";
    lookupError.value = reason + (displayed.value.length ? " 已保留上次的模型列表。" : "");
  } finally {
    if (request === controller) {
      discovering.value = false;
      request = undefined;
    }
  }
};

const handleSave = async () => {
  if (!formRef.value || submitting.value || discovering.value) return;
  drawerError.value = "";
  const valid = await formRef.value.validate().catch(() => false);
  if (!valid) {
    formRef.value?.$el.querySelector(".is-error input")?.focus();
    return;
  }

  if (discovering.value || !drawerVisible.value) return;
  if (form.key.trim() && !inventory.value?.some((m) => !m.missing)) {
    drawerError.value = "请先获取新令牌的模型。";
    return;
  }
  const models = pendingModels.value;
  if (!supportsAccess.value && models.some((m) => m.disabled !== undefined)) {
    drawerError.value = "当前后端尚未加载模型开关，请更新后端后再保存。";
    return;
  }
  if (!models.length) {
    drawerError.value = "当前没有可保存的模型。";
    return;
  }

  submitting.value = true;
  try {
    await saveAdminToken({
      id: editingId.value,
      name: form.name.trim(),
      key: form.key.trim() || undefined,
      disabled: !form.enabled,
      models,
    });
    koiMsgSuccess(editingId.value ? "令牌已更新" : "令牌已添加");
    drawerVisible.value = false;
    refresh();
  } catch (err) {
    drawerError.value = err instanceof Error ? err.message : "保存令牌失败，请重试。";
  } finally {
    submitting.value = false;
  }
};

const confirmDeleteToken = async (id: string, name: string) => {
  try {
    await ElMessageBox.confirm(
      `确定删除令牌「${name}」？删除后使用该令牌提交且尚未完成的图片或视频任务将无法继续查询状态。`,
      "删除令牌",
      {
        type: "warning",
        confirmButtonText: "确认删除",
        cancelButtonText: "取消",
      },
    );
  } catch {
    return false;
  }

  try {
    await removeAdminToken(id);
    koiMsgSuccess("令牌已删除");
    refresh();
    return true;
  } catch (err) {
    koiMsgWarning(err instanceof Error ? err.message : "删除失败，请重试。");
    return false;
  }
};

const handleDelete = (item: MiraToken) => {
  void confirmDeleteToken(item.id, item.name);
};

const handleDeleteCurrent = async () => {
  if (!editingId.value) return;
  const deleted = await confirmDeleteToken(editingId.value, form.name);
  if (deleted) drawerVisible.value = false;
};
</script>

<style lang="scss">
.mira-token-drawer.el-drawer {
  --el-drawer-padding-primary: clamp(14px, 3vw, 24px);
  max-width: 100%;

  .el-drawer__header {
    flex: none;
    margin: 0;
    padding-block: 18px;
    border-bottom: 1px solid var(--el-border-color-lighter);
  }
  .el-drawer__title {
    font-size: 17px;
    font-weight: 600;
  }
  .el-drawer__body {
    min-height: 0;
    overscroll-behavior: contain;
    padding: 0;
    .el-form-item {
      margin-bottom: 0;
      min-width: 0;
    }
    .el-form-item__label {
      font-size: 13px;
      line-height: 20px;
      margin-bottom: 6px;
    }
    .el-input__wrapper,
    .el-select__wrapper,
    .el-button:not(.is-link) {
      border-radius: 7px;
    }
  }
  .el-drawer__footer {
    flex: none;
    border-top: 1px solid var(--el-border-color-lighter);
    padding-block: 14px calc(14px + env(safe-area-inset-bottom, 0px));
  }
}
</style>

<style lang="scss" scoped>
.drawer-actions {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}
.save-error {
  margin-bottom: 12px;
  max-height: 20vh;
  overflow-y: auto;
  overflow-wrap: anywhere;
  text-align: left;
}

.priority {
  display: flex;
  justify-content: center;
  align-items: center;
  gap: 2px;
  span {
    min-width: 30px;
  }
  button {
    display: grid;
    place-items: center;
    width: 28px;
    height: 30px;
    font-size: 16px;
    border-radius: 5px;
    &:disabled {
      color: var(--el-text-color-placeholder);
      cursor: not-allowed;
    }
    &:enabled:hover {
      background: var(--el-fill-color);
      color: var(--sheet-blue);
    }
  }
}
.model-list {
  width: 100%;
  padding: 0;
  text-align: left;
  &:hover {
    color: var(--sheet-blue);
  }
}

.token-editor {
  height: 100%;
  display: flex;
  flex-direction: column;
  font-size: 13px;
  color: var(--el-text-color-regular);
}
.token-basics {
  padding: 18px 24px 22px;
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr) auto;
  gap: 18px 28px;
  align-items: start;
  border-bottom: 1px solid var(--el-border-color-lighter);
}
.token-warning {
  grid-column: 1/-1;
  margin: 0;
  color: var(--el-color-warning);
}
.key-state {
  display: flex;
  align-items: center;
  justify-content: space-between;
  width: 100%;
  gap: 10px;
  color: var(--el-text-color-regular);
  .el-input {
    flex: 1;
    min-width: 0;
  }
}
.inventory {
  min-height: 0;
  flex: 1;
  overflow-y: auto;
  padding: 0 24px 24px;
  line-height: 1.6;
  overflow-wrap: anywhere;
  header,
  .model-heading {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
  }
  header {
    justify-content: space-between;
    padding-block: 18px 12px;
  }
  h3,
  strong {
    font-size: 15px;
    color: var(--el-text-color-primary);
    margin: 0;
  }
  .access {
    margin: 0 0 0 auto;
    height: 26px;
  }
  .missing {
    color: var(--el-color-warning-dark-2);
    font-size: 12px;
  }
  small {
    font-weight: 400;
    margin-left: 4px;
    color: var(--el-text-color-secondary);
  }
  article {
    padding: 16px 0;
    border-bottom: 1px solid var(--el-border-color-lighter);
  }
  article:last-child {
    border-bottom: none;
  }
  .mode {
    border-radius: 6px;
    padding: 2px 8px;
    background: var(--el-color-primary-light-9);
    color: var(--el-color-primary);
    font-size: 12px;
    &.video {
      background: var(--el-color-success-light-9);
      color: var(--el-color-success-dark-2);
    }
    &.unknown {
      background: var(--el-fill-color);
      color: var(--el-text-color-regular);
    }
  }
  dl {
    display: grid;
    grid-template-columns: minmax(72px, 18%) minmax(0, 1fr);
    gap: 6px 14px;
    margin: 12px 0 0;
  }
  dd,
  p {
    margin: 0;
  }
  dt,
  .muted,
  .summary span {
    color: var(--el-text-color-secondary);
  }
  .summary span {
    margin-right: 12px;
  }
  p,
  details,
  a {
    margin-top: 8px;
  }
  summary {
    cursor: pointer;
    width: fit-content;
  }
  a {
    display: inline-block;
    color: var(--el-color-primary);
  }
  .lookup-error {
    color: var(--el-color-warning-dark-2);
  }
  .empty {
    text-align: center;
    padding: 44px 0;
  }
}
@media (max-width: 600px) {
  .token-basics {
    padding: 12px 16px 20px;
    grid-template-columns: minmax(0, 1fr) auto;
    gap: 18px;
  }
  .availability {
    grid-column: 2;
    grid-row: 1;
  }
  .credential {
    grid-column: 1/-1;
  }
  .inventory {
    padding-inline: 16px;
  }
}
</style>
