<template>
  <div class="generation-sheet mira-sheet" :data-density="density">
    <SheetToolbar
      v-model:query="filters.q"
      v-model:status="filters.status"
      v-model:kind="filters.kind"
      v-model:model="filters.model"
      v-model:date-range="filters.dateRange"
      v-model:sort="sort"
      v-model:density="density"
      :user-id="filters.userId"
      :models="allModelsSeen"
      :loading="loading"
      :columns="columnOptions"
      :hidden-keys="hiddenKeys"
      @toggle-column="toggleColumn"
      @reset-columns="resetColumns"
      @clear-user="clearUserFilter"
      @clear-filters="clearConditions"
      @refresh="refresh"
    />
    <div v-if="filters.userId" class="user-scope">
      仅查看用户 {{ filters.userId }} 的生成记录
      <el-button link type="primary" @click="clearUserFilter">移除限制</el-button>
    </div>
    <el-alert v-if="errorMessage" :title="errorMessage" type="error" show-icon :closable="false" />

    <div
      ref="scrollArea"
      class="sheet-scroll"
      :style="{ scrollPaddingInline: indexWidth + 'px ' + actionWidth + 'px' }"
      :aria-busy="loading"
      tabindex="0"
      aria-label="生成记录表格"
    >
      <table aria-label="生成记录" :style="{ minWidth: tableLayout.minWidth + 'px' }">
        <colgroup>
          <col :style="{ width: indexWidth + 'px' }" />
          <col
            v-for="field in tableLayout.columns"
            :key="field.key"
            :style="{ width: field.key === 'prompt' ? 'auto' : field.width + 'px' }"
          />
          <col :style="{ width: actionWidth + 'px' }" />
        </colgroup>
        <thead>
          <tr>
            <th scope="col" class="row-index">序号</th>
            <th
              v-for="field in tableLayout.columns"
              :key="field.key"
              scope="col"
              :data-field="field.key"
              :class="field.align"
              :aria-sort="sortDirection(field.key)"
            >
              {{ field.label }}
              <SortDown v-if="sortDirection(field.key) === 'descending'" class="sort-mark" />
              <SortUp v-if="sortDirection(field.key) === 'ascending'" class="sort-mark" />
            </th>
            <th scope="col" class="action">操作</th>
          </tr>
        </thead>
        <tbody v-if="!errorMessage">
          <tr
            v-for="({ row, preset }, index) in tableRows"
            :key="row.id"
            @dblclick="openDetail(row)"
          >
            <th scope="row" class="row-index">
              <button
                :aria-label="'查看第 ' + (rangeStart + index) + ' 条详情'"
                title="展开记录"
                @click="openDetail(row)"
              >
                <span>{{ rangeStart + index }}</span><FullScreen />
              </button>
            </th>
            <td v-if="isColumnVisible('asset')" class="center asset-cell">
              <div
                v-if="row.assets?.length"
                class="attachment"
                :title="row.reference_asset ? '包含参考图，可在详情中对比' : undefined"
                @dblclick.stop
              >
                <el-image
                  :src="miraAssetUrl(row.assets[0])"
                  :preview-src-list="row.assets.map(miraAssetUrl)"
                  loading="lazy"
                  preview-teleported
                  fit="cover"
                  class="asset-thumb"
                  alt="生成素材"
                >
                  <template #error><span class="muted">失效</span></template>
                </el-image>
                <span v-if="row.assets.length > 1" class="asset-count"
                  >+{{ row.assets.length - 1 }}</span
                >
                <span v-if="row.reference_asset" class="asset-ref"><Picture /></span>
              </div>
              <span v-else-if="row.kind === 'video'" class="muted">视频</span>
              <span v-else class="muted">{{
                row.status === "processing" ? "处理中" : row.status === "failed" ? "未生成" : "—"
              }}</span>
            </td>
            <td class="prompt-cell">
              <button class="prompt-text" :title="row.prompt || '未记录'" @click="openDetail(row)">
                <span class="text-lines">{{ row.prompt || "未记录" }}</span>
              </button>
              <button
                v-if="row.prompt"
                class="copy"
                title="复制提示词"
                aria-label="复制提示词"
                @click="copyPrompt(row.prompt)"
                @dblclick.stop
              >
                <CopyIcon />
              </button>
            </td>
            <td v-if="isColumnVisible('user')">
              <div class="person" :title="row.user_name || row.user_id">
                <span class="avatar">{{
                  (row.user_name || row.user_id || "?").slice(0, 1).toUpperCase()
                }}</span>
                <span class="truncate">{{ row.user_name || row.user_id }}</span>
              </div>
            </td>
            <td v-if="isColumnVisible('kind')" class="center">
              <span class="pill blue">{{ taskTypeLabel(row.kind) }}</span>
            </td>
            <td v-if="isColumnVisible('model')" :title="row.model">
              <span class="text-lines model-name">{{ row.model || "—" }}</span>
            </td>
            <td v-if="isColumnVisible('quality')" class="center">
              {{ preset?.resolution || "—" }}
            </td>
            <td v-if="isColumnVisible('size')" class="center image-size" :title="preset?.ratio">
              {{ preset?.ratio || "—" }}
            </td>
            <td v-if="isColumnVisible('status')" class="center">
              <span class="pill status" :class="statusMeta(row.status).type">{{
                statusMeta(row.status).label
              }}</span>
            </td>
            <td v-if="isColumnVisible('error')">
              <span v-if="row.status === 'failed'" class="text-lines" :title="row.error">{{
                row.error || "未提供失败原因"
              }}</span>
              <span v-else class="muted">—</span>
            </td>
            <td v-if="isColumnVisible('elapsed')" class="center" :title="elapsedHint(row)">
              {{ generationElapsed(row, refreshedAt) }}
            </td>
            <td v-if="isColumnVisible('usage')" class="number" :title="usageHint(row)">
              {{ row.usage?.total_tokens != null ? formatNumber(row.usage.total_tokens) : "—" }}
            </td>
            <td v-if="isColumnVisible('createdAt')" class="center date">
              <time :datetime="row.created_at">{{ formatTime(row.created_at) }}</time>
            </td>
            <td class="action"><button @click="openDetail(row)">详情</button></td>
          </tr>
        </tbody>
      </table>
      <SheetEmpty
        v-if="!total || errorMessage"
        variant="generations"
        title="暂无生成记录"
        :loading="loading"
        :error="errorMessage"
        :filtered="hasActiveFilters"
        @refresh="refresh"
        @reset="resetFilters"
      />
    </div>
    <SheetFooter v-model:page="currentPage" v-model:size="currentPageSize" :total="total" />

    <!-- 生成记录详情抽屉 -->
    <el-drawer
      v-model="drawerVisible"
      append-to-body
      title="生成记录详情"
      size="min(660px, 94vw)"
      destroy-on-close
    >
      <template v-if="activeRecord">
        <div v-if="activeRecord.kind !== 'video'" class="mb-18px">
          <div class="text-13px font-600 mb-10px text-[--el-text-color-primary]">
            生成素材与参考图
          </div>
          <div
            v-if="
              activeRecord.reference_asset || (activeRecord.assets && activeRecord.assets.length)
            "
            class="grid grid-cols-2 gap-12px"
          >
            <div v-if="activeRecord.reference_asset" class="asset-card">
              <div class="asset-card-label">上传参考图</div>
              <el-image
                :src="miraAssetUrl(activeRecord.reference_asset)"
                :preview-src-list="allPreviewUrls(activeRecord)"
                preview-teleported
                fit="contain"
                class="asset-large"
              />
            </div>
            <div
              v-for="(asset, idx) in activeRecord.assets || []"
              :key="asset + idx"
              class="asset-card"
            >
              <div class="asset-card-label">生成成品 #{{ idx + 1 }}</div>
              <el-image
                :src="miraAssetUrl(asset)"
                :preview-src-list="allPreviewUrls(activeRecord)"
                preview-teleported
                fit="contain"
                class="asset-large"
              />
            </div>
          </div>
          <MiraEmptyState
            v-else
            compact
            variant="generations"
            title="本次记录未产出可用素材"
            description="任务失败或尚未完成时不会归档成品图片。"
          />
        </div>

        <div class="mb-18px">
          <div class="flex items-center justify-between mb-8px">
            <span class="text-13px font-600 text-[--el-text-color-primary]">提示词</span>
            <el-button
              v-if="activeRecord.prompt"
              link
              type="primary"
              size="small"
              @click="copyPrompt(activeRecord.prompt)"
            >
              复制提示词
            </el-button>
          </div>
          <div class="prompt-detail-box">{{ activeRecord.prompt || "未记录" }}</div>
        </div>

        <el-descriptions :column="narrowScreen ? 1 : 2" border size="small">
          <el-descriptions-item label="生成状态">
            <el-tag :type="statusMeta(activeRecord.status).type" size="small">
              {{ statusMeta(activeRecord.status).label }}
            </el-tag>
          </el-descriptions-item>
          <el-descriptions-item label="任务类型">
            {{ taskTypeLabel(activeRecord.kind) }}
          </el-descriptions-item>
          <el-descriptions-item label="生成耗时">
            <span :title="elapsedHint(activeRecord)">{{
              generationElapsed(activeRecord, refreshedAt)
            }}</span>
          </el-descriptions-item>
          <el-descriptions-item label="用户">
            {{ activeRecord.user_name || activeRecord.user_id }}
          </el-descriptions-item>
          <el-descriptions-item label="模型">
            {{ [activeRecord.model, activeRecord.provider].filter(Boolean).join(" · ") }}
          </el-descriptions-item>
          <el-descriptions-item label="质量 / 分辨率">
            {{ presetFor(activeRecord)?.resolution || "—" }}
          </el-descriptions-item>
          <template v-if="activeRecord.kind === 'video'">
            <el-descriptions-item label="视频时长">{{
              activeRecord.seconds ? activeRecord.seconds + " 秒" : "未记录"
            }}</el-descriptions-item>
            <el-descriptions-item label="本地编号" :span="2">
              <span style="overflow-wrap: anywhere">{{ activeRecord.id }}</span>
            </el-descriptions-item>
            <el-descriptions-item label="提交回执" :span="2">
              {{ receiptText(activeRecord.receipt) }}
            </el-descriptions-item>
            <el-descriptions-item v-if="activeRecord.last_query" label="最近查询" :span="2">
              {{ receiptText(activeRecord.last_query) }}
            </el-descriptions-item>
          </template>
          <el-descriptions-item v-else label="请求参数" :span="2">
            <template v-if="activeRecord.provider_default"
              >上游默认，未指定质量、分辨率或比例</template
            >
            <template v-else>
              size {{ activeRecord.size || "—" }} · quality
              {{ activeRecord.request_quality || "—" }} · resolution
              {{ activeRecord.request_resolution || "—" }}
            </template>
          </el-descriptions-item>
          <el-descriptions-item label="画幅比例">
            {{ presetFor(activeRecord)?.ratio || "—" }}
          </el-descriptions-item>
          <el-descriptions-item v-if="activeRecord.kind !== 'video'" label="调用令牌" :span="2">
            {{ activeRecord.token_name || "—" }}
          </el-descriptions-item>
          <el-descriptions-item v-if="activeRecord.kind !== 'video'" label="总消耗 Token">
            <strong class="text-[--el-color-primary]">
              {{
                activeRecord.usage?.total_tokens
                  ? formatNumber(activeRecord.usage.total_tokens)
                  : "上游未返回"
              }}
            </strong>
          </el-descriptions-item>
          <el-descriptions-item v-if="activeRecord.kind !== 'video'" label="输入 / 输出 Token">
            <template v-if="activeRecord.usage">
              {{ formatNumber(activeRecord.usage.input_tokens || 0) }} /
              {{ formatNumber(activeRecord.usage.output_tokens || 0) }}
            </template>
            <template v-else>—</template>
          </el-descriptions-item>
          <el-descriptions-item label="创建时间" :span="2">
            {{ formatTime(activeRecord.created_at) }}
          </el-descriptions-item>
          <el-descriptions-item label="更新时间" :span="2">
            {{ formatTime(activeRecord.updated_at) }}
          </el-descriptions-item>
          <el-descriptions-item
            v-if="activeRecord.status === 'failed' || activeRecord.error"
            :label="activeRecord.status === 'failed' ? '失败原因' : '查询说明'"
            :span="2"
          >
            <span class="text-[--el-color-danger]">{{
              activeRecord.error || "未提供失败原因"
            }}</span>
          </el-descriptions-item>
        </el-descriptions>
        <ParameterDetails :key="activeRecord.id" :record="activeRecord" />
      </template>
    </el-drawer>
  </div>
</template>

<script setup lang="ts" name="miraGenerationsPage">
import { computed, reactive, ref, watch } from "vue";
import { usePagedQuery } from "@/components/MiraDataTable/usePagedQuery";
import { useElementSize, useMediaQuery } from "@vueuse/core";
import { useRoute, useRouter } from "vue-router";
import { useMiraTable } from "@/components/MiraDataTable/useMiraTable";
import MiraEmptyState from "@/components/MiraEmptyState/index.vue";
import { getAdminGenerations, miraAssetUrl, type MiraGenerationRecord } from "@/api/mira/index.ts";
import { koiMsgSuccess, koiMsgWarning } from "@/utils/koi.ts";
import { Picture, SortDown, SortUp, FullScreen, CopyIcon } from "@/icons";
import SheetFooter from "@/components/MiraDataTable/SheetFooter.vue";
import SheetEmpty from "@/components/MiraDataTable/SheetEmpty.vue";
import SheetToolbar from "./SheetToolbar.vue";
import ParameterDetails from "./ParameterDetails.vue";
import { statusMeta } from "./status";
import { generationElapsed, elapsedHint } from "./elapsed";

const route = useRoute();
const router = useRouter();
const scrollArea = ref<HTMLElement>();
const { width: sheetWidth } = useElementSize(scrollArea);
const narrowScreen = useMediaQuery("(max-width: 560px)");
const density = ref("normal");
const sort = ref("default");
const records = ref<MiraGenerationRecord[]>([]);
const refreshedAt = ref(Date.now());
const allModelsSeen = ref<string[]>([]);

const indexWidth = 44;
const actionWidth = 66;
const fields = [
  { key: "asset", label: "生成素材", width: 76, align: "center" },
  { key: "prompt", label: "提示词", width: 280 },
  { key: "user", label: "用户", width: 88 },
  { key: "kind", label: "任务类型", width: 88, align: "center" },
  { key: "model", label: "模型", width: 180 },
  { key: "quality", label: "质量 / 分辨率", width: 110, align: "center" },
  { key: "size", label: "比例", width: 62, align: "center" },
  { key: "status", label: "生成状态", width: 84, align: "center" },
  { key: "error", label: "失败原因", width: 320 },
  { key: "elapsed", label: "生成耗时", width: 108, align: "center" },
  { key: "usage", label: "Token", width: 78, align: "number" },
  { key: "createdAt", label: "创建时间", width: 158, align: "center" },
];
const columnOptions = fields.filter((field) => field.key !== "prompt");
const recordTotal = ref(0);
const sortDirection = (key: string) => {
  if (
    (key === "createdAt" && sort.value === "newest") ||
    (key === "usage" && sort.value === "most")
  )
    return "descending";
  if (
    (key === "createdAt" && sort.value === "oldest") ||
    (key === "usage" && sort.value === "least")
  )
    return "ascending";
  return undefined;
};
const {
  hiddenKeys,
  toggleColumn,
  resetColumns,
  isColumnVisible,
  currentPage,
  currentPageSize,
  total,
  pagedRows,
  rangeStart,
} = useMiraTable({
  storageKey: "generations",
  columns: columnOptions,
  get data() {
    return records.value;
  },
  get serverTotal() {
    return recordTotal.value;
  },
});
// 旧版的「用户与模型」已拆分为三个独立字段。
if (hiddenKeys.value.includes("userModel")) {
  hiddenKeys.value = hiddenKeys.value.flatMap((key) =>
    key === "userModel" ? ["user", "kind", "model"] : [key],
  );
}
const tableLayout = computed(() => {
  const columns = fields
    .filter((field) => isColumnVisible(field.key))
    .map((field) => ({ ...field }));
  for (const col of columns) {
    // 小屏滚动到提示词时，让文字和复制按钮都能放在两侧固定列之间。
    if (col.key === "prompt" && sheetWidth.value) {
      col.width = Math.min(col.width, Math.max(200, sheetWidth.value - indexWidth - actionWidth));
    }
  }
  const minWidth = columns.reduce((sum, col) => sum + col.width, indexWidth + actionWidth);
  const extra = Math.max(0, sheetWidth.value - minWidth);
  // 用户和模型适度扩展，表格的其余空间全部留给提示词。
  for (const col of columns) {
    if (col.key === "user") col.width += Math.min(48, Math.floor(extra * 0.15));
    if (col.key === "model") col.width += Math.min(96, Math.floor(extra * 0.25));
  }
  return { columns, minWidth };
});

const receiptText = (receipt: MiraGenerationRecord["receipt"]) => {
  if (!receipt) return "无回执诊断记录";
  const fields =
    receipt.http &&
    receipt.http >= 200 &&
    receipt.http < 300 &&
    !["json", "large", "read", "timeout"].includes(receipt.code)
      ? "编号字段 " +
        ([receipt.has_id && "id", receipt.has_task_id && "task_id"].filter(Boolean).join("、") ||
          "无")
      : "";
  return [
    receipt.stage === "download" && "成片下载",
    receipt.http && "HTTP " + receipt.http,
    receipt.elapsed_ms + " 毫秒",
    fields,
    receipt.code,
  ]
    .filter(Boolean)
    .join(" · ");
};

const taskTypeLabel = (kind: MiraGenerationRecord["kind"]) =>
  kind === "video" ? "视频生成" : "图片生成";

const presetFor = ({
  size,
  provider_default,
  quality_label,
  tier,
  ratio,
  kind,
  request_resolution,
}: MiraGenerationRecord) => {
  if (kind === "video") return { resolution: request_resolution || "—", ratio };
  if (provider_default) return { resolution: "上游默认", ratio: "未知" };
  if (quality_label || tier || ratio)
    return {
      resolution: [quality_label, tier].filter(Boolean).join(" · ") || "未知",
      ratio: ratio || "未知",
    };
  // 旧记录仅保留请求像素尺寸，不能从它推测质量。
  const match = size?.match(/^(\d+)\s*[x×]\s*(\d+)$/i);
  if (!match) return;
  const width = Number(match[1]);
  const height = Number(match[2]);
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || !width || !height) return;

  // 非预设尺寸也可约分得到画幅，但不推测质量档位。
  let a = width,
    b = height;
  while (b) [a, b] = [b, a % b];
  return { ratio: `${width / a}:${height / a}`, resolution: undefined };
};
const tableRows = computed(() => pagedRows.value.map((row) => ({ row, preset: presetFor(row) })));

const filters = reactive({
  q: "",
  status: "",
  kind: "",
  model: "",
  userId: typeof route.query.user_id === "string" ? route.query.user_id : "",
  dateRange: null as [string, string] | null,
});
const hasActiveFilters = computed(() =>
  Boolean(
    filters.q.trim() ||
    filters.status ||
    filters.kind ||
    filters.model ||
    filters.userId ||
    filters.dateRange?.length,
  ),
);

const usageHint = (row: MiraGenerationRecord) =>
  row.usage
    ? `输入 ${formatNumber(row.usage.input_tokens || 0)} / 输出 ${formatNumber(row.usage.output_tokens || 0)}`
    : "上游未返回";

const drawerVisible = ref(false);
const activeRecord = ref<MiraGenerationRecord | null>(null);

const formatNumber = (n: number) => new Intl.NumberFormat("zh-CN").format(n || 0);

const formatTime = (iso: string) => {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const pad = (v: number) => String(v).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
};

// 将浏览器本地自然日转为含时区偏移的精确 RFC3339 闭区间边界 [00:00:00.000, 23:59:59.999]
const toLocalDayBoundaryIso = (ymd: string, endOfDay: boolean) => {
  const [y, m, d] = ymd.split("-").map(Number);
  const dt = endOfDay ? new Date(y, m - 1, d, 23, 59, 59, 999) : new Date(y, m - 1, d, 0, 0, 0, 0);
  return dt.toISOString();
};

const allPreviewUrls = (rec: MiraGenerationRecord) => {
  const list: string[] = [];
  if (rec.reference_asset) list.push(miraAssetUrl(rec.reference_asset));
  for (const a of rec.assets || []) list.push(miraAssetUrl(a));
  return list;
};

const openDetail = (row: MiraGenerationRecord) => {
  activeRecord.value = row;
  drawerVisible.value = true;
};

const copyPrompt = async (text: string) => {
  try {
    await navigator.clipboard.writeText(text);
    koiMsgSuccess("提示词已复制");
  } catch {
    koiMsgWarning("浏览器不支持自动复制，请打开详情手动复制");
  }
};

watch([filters, sort, currentPageSize], () => {
  currentPage.value = 1;
  if (scrollArea.value) scrollArea.value.scrollTop = 0;
});
watch(currentPage, () => {
  if (scrollArea.value) scrollArea.value.scrollTop = 0;
});

const { loading, errorMessage, refresh } = usePagedQuery(
  () => {
    const [fromDay, toDay] = filters.dateRange ?? [];
    return {
      page: currentPage.value,
      page_size: currentPageSize.value,
      sort: sort.value,
      q: filters.q,
      status: filters.status,
      kind: filters.kind,
      model: filters.model,
      user_id: filters.userId,
      from: fromDay ? toLocalDayBoundaryIso(fromDay, false) : undefined,
      to: toDay ? toLocalDayBoundaryIso(toDay, true) : undefined,
    };
  },
  getAdminGenerations,
  (result) => {
    refreshedAt.value = Date.now();
    records.value = result.records;
    recordTotal.value = result.total;
    allModelsSeen.value = result.models;
  },
  () => !drawerVisible.value,
);

const clearUserFilter = () => {
  if (filters.userId) {
    filters.userId = "";
    const { user_id, ...query } = route.query;
    void router.replace({ path: route.path, query });
  }
};
const clearConditions = () => {
  filters.status = "";
  filters.kind = "";
  filters.model = "";
  filters.dateRange = null;
  clearUserFilter();
};
const resetFilters = () => {
  filters.q = "";
  clearConditions();
};
watch(
  () => route.query.user_id,
  (value) => {
    filters.userId = typeof value === "string" ? value : "";
  },
);
</script>

<style scoped lang="scss" src="./sheet.scss"></style>

<style scoped lang="scss">
.prompt-detail-box {
  padding: 12px 14px;
  border-radius: 8px;
  border: 1px solid var(--el-border-color-lighter);
  background: var(--el-fill-color-lighter);
  white-space: pre-wrap;
  word-break: break-word;
  line-height: 1.6;
  font-size: 13px;
}

.asset-card {
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 10px;
  padding: 8px;
  background: var(--el-fill-color-lighter);
}

.asset-card-label {
  font-size: 12px;
  color: var(--el-text-color-secondary);
  margin-bottom: 6px;
}

.asset-large {
  width: 100%;
  height: 180px;
  border-radius: 6px;
  background: var(--el-bg-color);
}
</style>
