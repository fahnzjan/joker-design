<template>
  <section class="capabilities" ref="editor" :aria-label="model.id + ' 的模型配置'">
    <header class="model-heading">
      <h3>{{ model.id }}</h3>
      <el-button
        v-if="!videoOnly"
        link
        :icon="Edit"
        :aria-expanded="showProvider"
        @click="showProvider = !showProvider"
      >
        {{ provider || "公开通道名" }}
      </el-button>
    </header>
    <div v-if="suggestions?.length" class="video-policy">
      <strong>从 SubRouter 导入配置</strong>
      <p v-if="prefilled && model.video_route === prefilled">
        已按令牌名称预填 {{ model.video_profile?.provider }} · #{{
          prefilled
        }}，请核对实际绑定的商家。
      </p>
      <p
        v-else-if="
          matchingPreset && model.video_profile && model.video_route !== matchingPreset.listing
        "
        style="color: var(--el-color-warning)"
      >
        当前配置为 {{ model.video_profile.provider }}，与令牌名称
        {{ tokenName }} 不一致。请核对绑定商家后再套用。
      </p>
      <p v-else>选择令牌绑定的商家即可填入参数。套用配置不会切换上游商家。</p>
      <div v-for="item in orderedPresets" :key="item.listing" class="preset-choice">
        <a
          :href="'https://subrouter.ai/models/' + item.listing"
          target="_blank"
          rel="noopener noreferrer"
        >
          {{ item.provider }} · #{{ item.listing }} ↗
        </a>
        <el-button plain size="small" :disabled="disabled" @click="emit('apply', item)">
          {{ model.video_route === item.listing ? "重新套用" : "套用配置" }}
        </el-button>
      </div>
    </div>
    <el-input
      v-if="showProvider"
      v-model.trim="provider"
      aria-label="公开通道名"
      maxlength="40"
      placeholder="可选，用于区分同名模型，请勿填写密钥"
    />
    <VideoSettings
      v-if="canVideo"
      :model="model"
      :routes="routes"
      :listing="listing"
      :merchant="merchant"
      :has-presets="suggestions?.some((item) => !!item.model.video_profile)"
    />
    <template v-if="!videoOnly">
      <div class="size-policy">
        <span>尺寸协议</span>
        <el-select v-model="sizeMode" aria-label="尺寸协议" :disabled="disabled">
          <el-option label="沿用通道协议" value="auto" />
          <el-option label="按配置原样传递" value="configured" />
          <el-option label="自定义像素尺寸" value="custom-pixels" />
          <el-option label="按画幅传递 size" value="ratios" />
          <el-option
            v-if="sizeMode === 'pixstudio-quality'"
            label="旧版 · 画质与画幅"
            value="pixstudio-quality"
          />
          <el-option
            v-if="sizeMode === 'pixstudio-seedream'"
            label="旧版 · 分辨率与画幅"
            value="pixstudio-seedream"
          />
        </el-select>
      </div>
      <div class="size-policy">
        <span>单次请求 n</span>
        <el-select
          aria-label="图片数量"
          :model-value="model.profile?.count || 'auto'"
          @change="setCount"
        >
          <el-option label="沿用原协议" value="auto" />
          <el-option label="省略 n" value="omit" />
          <el-option label="发送 n = 1" value="one" />
        </el-select>
      </div>
      <NumberOptionsEditor
        label="生成张数"
        unit="张"
        :limit="8"
        :disabled="disabled"
        :model-value="model.profile?.counts ?? { min: 1, max: 8, step: 1 }"
        @update:model-value="ensureProfile().counts = $event"
      />
      <div v-if="sizeMode === 'ratios'" class="size-policy">
        <span>可选画幅</span>
        <el-input-tag
          aria-label="可选画幅"
          :model-value="model.profile?.ratios || []"
          @update:model-value="setRatios"
          placeholder="输入 16:9 后按回车添加"
        />
      </div>
      <p v-if="sizeMode === 'ratios'" class="hint">
        图片尺寸留空。每个档位使用相同的画幅列表，选择画幅后发送到 size。
      </p>
      <p v-if="sizeMode === 'custom-pixels'" class="hint">
        仅适用于支持自定义宽高的接口。在「图片尺寸」中填写正方形尺寸，以其边长为上限，按前台所选画幅计算宽高。
      </p>
      <p v-else-if="sizeMode === 'pixstudio-quality'" class="hint">
        上游画质 low、medium、high 分别对应 1K、2K、4K。图片尺寸留空，由前台选择画幅。
      </p>
      <p v-else-if="sizeMode === 'pixstudio-seedream'" class="hint">
        在「上游分辨率」中填写接口要求的档位。「图片尺寸」留空，画幅由前台选择。图生图通过 JSON 的
        image_urls 字段发送参考图。
      </p>
      <p v-else-if="sizeMode === 'auto'" class="hint">
        兼容 SubRouter 的 4K生图和 PixStudio 旧配置。其他通道按参数原样传递。
      </p>
      <div class="modes" role="group" aria-label="任务类型">
        <button
          v-for="mode in modes"
          :key="mode.label"
          type="button"
          :aria-pressed="mode.edit === edit"
          :disabled="disabled"
          @click="switchMode(mode.edit)"
        >
          {{ mode.label }} <span>{{ mode.count }}</span>
        </button>
      </div>
      <template v-if="available">
        <div class="section-title">
          <h4>生图质量</h4>
          <span>可多选</span>
          <el-button
            link
            :icon="Plus"
            :disabled="full"
            @click="insert({ kind: edit ? '' : 'generation' })"
            >自定义</el-button
          >
        </div>
        <div
          class="tier-options"
          role="group"
          :aria-label="(edit ? '图生图' : '文生图') + '质量档位'"
        >
          <button
            v-for="tier in choices"
            type="button"
            :key="tier"
            :aria-pressed="selected.has(tier)"
            :disabled="disabled || (full && !selected.has(tier))"
            @click="toggleTier(edit, tier)"
          >
            {{ tier }} <Check v-if="selected.has(tier)" />
          </button>
        </div>
        <div class="default-row">
          <el-checkbox
            :model-value="hasDefault"
            :disabled="full && !hasDefault"
            @change="toggleDefault"
          >
            上游默认
          </el-checkbox>
          <span>由上游决定尺寸、分辨率和画质</span>
        </div>
      </template>
      <p v-else class="issue">当前接口列表不支持此模式。</p>

      <div class="section-title">
        <h4>请求参数</h4>
        <el-button link :icon="QuestionFilled" :aria-expanded="help" @click="help = !help"
          >填写说明</el-button
        >
      </div>
      <div v-if="help" class="hint">
        <p>「分辨率档位」和「质量名称」用于前台展示。档位不会自动换算为像素。</p>
        <p>只填写接口文档明确支持的参数，留空表示不指定该参数。</p>
        <ul>
          <li>图片尺寸（size）可填接口支持的档位、宽高比或像素尺寸。</li>
          <li>上游分辨率（resolution）填写接口要求的分辨率值。已指定精确像素时请留空。</li>
          <li>上游画质（quality）填写接口要求的画质值，请勿将参数值翻译成中文。</li>
        </ul>
      </div>
      <p v-if="edit" class="hint">仅限单张参考图。请核对接收格式，参考图可能单独计费。</p>
      <div v-if="available && !rows.length" class="empty-rules">
        <span class="empty-icon"><Setting /></span>
        <strong>尚未配置{{ edit ? "图生图" : "文生图" }}</strong>
        <span>选择档位后在此填写参数，未配置的模式不会开放</span>
      </div>
      <div v-if="available && pending.length" class="quick-map">
        <span>将 {{ pending.length }} 个未配置参数的档位填入</span>
        <el-button size="small" @click="applyTier('size')">图片尺寸</el-button>
        <el-button size="small" @click="applyTier('resolution')">上游分辨率</el-button>
      </div>
      <article
        v-for="{ rule, i } in rows"
        :key="i"
        :data-index="i"
        :class="{ expanded: current === rule }"
      >
        <header class="rule-heading">
          <button
            type="button"
            :aria-expanded="current === rule"
            :disabled="disabled"
            @click="current = current === rule ? undefined : rule"
          >
            <ArrowDown />
            <b>{{
              rule.use_default
                ? "上游默认"
                : [rule.tier, rule.quality_label].filter(Boolean).join(" · ") || "自定义"
            }}</b>
            <span :class="{ pending: issues[i] }" :title="issues[i] || summary(rule)">{{
              issues[i] ? "待补全" : summary(rule)
            }}</span>
          </button>
          <el-button
            v-if="!rule.use_default"
            link
            :disabled="full || !available"
            @click="insert({ ...rule }, i + 1)"
            >复制</el-button
          >
          <el-button link @click="remove(i)">移除</el-button>
        </header>
        <div v-if="current === rule" class="rule-body">
          <el-select
            v-if="edit"
            v-model="rule.kind"
            aria-label="图生图输入格式"
            placeholder="请选择图片输入格式"
          >
            <el-option label="multipart · image 文件" value="edit-multipart" />
            <el-option label="JSON · image_urls（data URL）" value="edit-json" />
          </el-select>
          <div v-if="!rule.use_default" class="mapping">
            <label v-for="field in fields" :key="field.key">
              {{ field.label }}
              <el-input
                :model-value="rule[field.key]"
                @update:model-value="updateField(rule, field.key, $event)"
                :maxlength="field.limit"
                :placeholder="field.hint"
              />
            </label>
          </div>
          <p v-else>不发送图片尺寸、上游分辨率和上游画质参数。</p>
          <p v-if="issues[i]" :class="{ issue: invalid === rule }" role="status">{{ issues[i] }}</p>
        </div>
      </article>
    </template>
  </section>
</template>

<script setup lang="ts">
import { computed, nextTick, ref, toRef, watch } from "vue";
import { ElMessageBox } from "element-plus";
import { Edit, Plus, Check, ArrowDown, QuestionFilled, Setting } from "@/icons";
import type {
  ImageRule,
  MiraModel,
  MiraProfile,
  VideoRoute,
  ModelPreset,
} from "@/api/mira/index.ts";
import VideoSettings from "./VideoSettings.vue";
import NumberOptionsEditor from "./NumberOptionsEditor.vue";
import { ruleIssues, supports } from "./rule-issues";

const props = defineProps<{
  model: MiraModel;
  listing?: number;
  merchant?: string;
  tokenName?: string;
  prefilled?: string;
  disabled?: boolean;
  videoRoutes?: VideoRoute[];
  suggestions?: ModelPreset[];
}>();
const emit = defineEmits<{ apply: [item: ModelPreset] }>();
const model = toRef(props, "model");
const matchingPreset = computed(() => {
  const name = props.tokenName?.trim().toLowerCase();
  const matches = props.suggestions?.filter(
    (p) => p.model.video_profile && p.provider.trim().toLowerCase() === name,
  );
  return matches?.length === 1 ? matches[0] : undefined;
});
const orderedPresets = computed(() => {
  const match = matchingPreset.value;
  const choices = props.suggestions ?? [];
  return match ? [match, ...choices.filter((p) => p !== match)] : choices;
});
const endpoints = computed(() => model.value.supported_endpoint_types || []);
const routes = computed(() =>
  (props.videoRoutes || []).filter(
    (v) =>
      v.model === model.value.id &&
      (!endpoints.value.length || endpoints.value.includes("openai-video")),
  ),
);
const canVideo = computed(
  () => !endpoints.value.length || endpoints.value.includes("openai-video"),
);
const videoOnly = computed(
  () =>
    !model.value.profile?.rules?.length &&
    (endpoints.value.length
      ? endpoints.value.every((e) => e === "openai-video")
      : !!model.value.video_route || routes.value.length > 0),
);
const editor = ref<HTMLElement>();
const current = ref<ImageRule>();
const invalid = ref<ImageRule>();
const help = ref(false);
const showProvider = ref(false);
const ensureProfile = () => (model.value.profile ??= { provider: "", rules: [] });
const provider = computed({
  get: () => model.value.profile?.provider || "",
  set: (value) => {
    ensureProfile().provider = value;
  },
});

const sizeMode = computed({
  get: () => model.value.profile?.size_mode || "auto",
  set: (value: NonNullable<MiraProfile["size_mode"]> | "auto") => {
    const profile = ensureProfile();
    if (value !== "ratios") delete profile.ratios;
    if (value === "auto") delete profile.size_mode;
    else profile.size_mode = value;
  },
});

function setCount(value: "one" | "omit" | "auto") {
  if (value === "auto") delete ensureProfile().count;
  else ensureProfile().count = value;
}
function setRatios(value: string[]) {
  ensureProfile().ratios = value;
}
const rules = computed(() => model.value.profile?.rules || []);
const issues = computed(() => ruleIssues(model.value));
const full = computed(() => rules.value.length >= 256);
const modes = computed(() =>
  [
    { label: "文生图", edit: false },
    { label: "图生图", edit: true },
  ]
    .map((mode) => ({
      ...mode,
      count: rules.value.filter((r) => (r.kind !== "generation") === mode.edit).length,
    }))
    .filter((mode) => mode.count || supports(model.value, mode.edit)),
);
const edit = ref(modes.value.find((m) => m.count)?.edit ?? modes.value[0]?.edit ?? false);
watch(modes, (items) => {
  if (items.length && !items.some((m) => m.edit === edit.value)) switchMode(items[0].edit);
});
const available = computed(() => supports(model.value, edit.value));
const rows = computed(() =>
  rules.value
    .map((rule, i) => ({ rule, i }))
    .filter(({ rule }) => (rule.kind !== "generation") === edit.value),
);
const hasDefault = computed(() => rows.value.some(({ rule }) => rule.use_default));
const selected = computed(
  () => new Set(rows.value.flatMap(({ rule }) => (rule.tier ? [rule.tier] : []))),
);
// Display suggestions only. No tier implies an upstream parameter or a pixel size.
const choices = computed(() => [
  ...new Set(["0.5K", "1K", "1.5K", "2K", "2.5K", "3K", "4K", "8K", ...selected.value]),
]);
const pending = computed(() =>
  sizeMode.value === "ratios"
    ? []
    : rows.value.filter(({ rule: r }) => r.tier && !r.size && !r.quality && !r.resolution),
);
function applyTier(key: "size" | "resolution") {
  for (const { rule } of pending.value) rule[key] = rule.tier;
}
function summary(r: ImageRule) {
  return [
    r.kind === "edit-json" && "JSON",
    r.kind === "edit-multipart" && "multipart",
    r.use_default && "由上游决定尺寸和画质",
    r.size && "图片尺寸 " + r.size,
    r.resolution && "上游分辨率 " + r.resolution,
    r.quality && "上游画质 " + r.quality,
  ]
    .filter(Boolean)
    .join(" · ");
}
function switchMode(value: boolean) {
  if (edit.value === value) return;
  edit.value = value;
  current.value = undefined;
}
function reveal(index: number) {
  const rule = rules.value[index];
  edit.value = rule.kind !== "generation";
  current.value = rule;
  nextTick(() =>
    editor.value
      ?.querySelector('[data-index="' + index + '"]')
      ?.scrollIntoView({ block: "nearest" }),
  );
}
defineExpose({
  reveal(index: number) {
    invalid.value = rules.value[index];
    reveal(index);
  },
});
function insert(rule: ImageRule, index = rules.value.length) {
  if (full.value) return;
  ensureProfile().rules.splice(index, 0, rule);
  reveal(index);
}
function remove(index: number) {
  if (current.value === rules.value[index]) current.value = undefined;
  rules.value.splice(index, 1);
}
function toggleDefault() {
  const existing = rows.value.find(({ rule }) => rule.use_default);
  if (existing) remove(existing.i);
  else insert({ kind: edit.value ? "" : "generation", use_default: true });
}
async function toggleTier(edit: boolean, tier: string) {
  const profile = ensureProfile();
  const matches = (rule: ImageRule) => rule.tier === tier && (rule.kind !== "generation") === edit;
  const existing = profile.rules.filter(matches);
  if (!existing.length) {
    if (full.value) return;
    // Multi-select stays in place. Only jump for explicit edits or a failed save.
    profile.rules.push({ kind: edit ? "" : "generation", tier });
    current.value = profile.rules[profile.rules.length - 1];
    return;
  }
  if (
    existing.some(
      (r) => r.quality_label || r.size || r.quality || r.resolution || r.kind.startsWith("edit-"),
    )
  ) {
    try {
      await ElMessageBox.confirm(
        `取消勾选将移除当前模型${edit ? "图生图" : "文生图"} ${tier} 的 ${existing.length} 个组合，保存后生效。`,
        "移除档位",
        { type: "warning", confirmButtonText: "移除", cancelButtonText: "保留" },
      );
    } catch {
      return;
    }
  }
  if (current.value && matches(current.value)) current.value = undefined;
  profile.rules = profile.rules.filter((rule) => !matches(rule));
}

const fields = [
  { key: "tier", label: "分辨率档位", limit: 20, hint: "前台显示，如 2K" },
  { key: "quality_label", label: "质量名称", limit: 20, hint: "前台显示" },
  { key: "size", label: "图片尺寸", limit: 40, hint: "档位、比例或像素" },
  { key: "resolution", label: "上游分辨率", limit: 40, hint: "留空省略" },
  { key: "quality", label: "上游画质", limit: 40, hint: "留空省略" },
] as const;

function updateField(rule: ImageRule, key: (typeof fields)[number]["key"], value: string) {
  rule[key] = value.trim();
  // Keep untouched legacy rows intact, but do not resubmit an obsolete ratio after a size edit.
  if (key === "size") delete rule.ratio;
}
</script>

<style scoped lang="scss">
.preset-choice {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.video-policy {
  display: grid;
  gap: 10px;
  margin: 12px 0;
  padding: 16px;
  border: 1px solid var(--el-border-color);
  border-radius: 10px;
  a {
    color: var(--el-color-primary);
  }
}
.size-policy {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  align-items: center;
  gap: 12px;
  margin: 12px 0;
}
.capabilities {
  padding: 0;
  overflow-y: auto;
  min-width: 0;
  color: var(--el-text-color-regular);
  line-height: 1.55;
  font-size: 13px;
}
button:not(.el-button) {
  cursor: pointer;
  font: inherit;
  color: inherit;
  background: transparent;
  padding: 0;
  border: 0;
  &:disabled {
    opacity: 0.55;
    cursor: default;
  }
}
.el-button.is-link {
  font-size: 13px;
  color: var(--el-text-color-regular);
}
.el-button.is-link:hover {
  color: var(--el-color-primary);
}
.model-heading,
.section-title,
.default-row,
.modes,
.rule-heading,
.quick-map {
  display: flex;
  gap: 10px;
  align-items: center;
}
h3,
h4,
b,
.empty-rules strong {
  margin: 0;
  color: var(--el-text-color-primary);
  font-weight: 600;
}
h3 {
  font-size: 18px;
  overflow-wrap: anywhere;
}
h4 {
  font-size: 14px;
}
.model-heading,
.section-title {
  margin-bottom: 10px;
  .el-button {
    margin-left: auto;
    max-width: 44%;
  }
  :deep(.el-button > span) {
    white-space: normal;
    overflow-wrap: anywhere;
    line-height: 1.5;
  }
}
.modes {
  gap: 26px;
  margin: 6px 0 16px;
  border-bottom: 1px solid var(--el-border-color-lighter);
  button {
    display: flex;
    align-items: center;
    gap: 7px;
    padding: 10px 0;
    margin-bottom: -1px;
    font-size: 14px;
    font-weight: 500;
    border-bottom: 2px solid transparent;
    span {
      border-radius: 6px;
      padding: 0 6px;
      font-size: 12px;
      background: var(--el-fill-color);
    }
    &[aria-pressed="true"] {
      color: var(--el-color-primary);
      border-color: currentColor;
      span {
        background: var(--el-color-primary-light-9);
      }
    }
  }
}
.tier-options {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 8px;
  button {
    position: relative;
    padding: 8px 6px;
    border: 1px solid var(--el-border-color);
    border-radius: 8px;
    color: var(--el-text-color-primary);
    font-size: 14px;
    font-weight: 500;
    overflow-wrap: anywhere;
    &:hover:enabled,
    &[aria-pressed="true"] {
      color: var(--el-color-primary);
      border-color: currentColor;
    }
    &[aria-pressed="true"] {
      background: var(--el-color-primary-light-9);
    }
    svg {
      position: absolute;
      right: 4px;
      bottom: 3px;
      font-size: 12px;
    }
  }
}
.default-row {
  margin: 5px 0 12px;
  :deep(.el-checkbox) {
    margin-right: 0;
  }
  :deep(.el-checkbox__label) {
    font-size: 13px;
  }
}
.section-title > span,
.default-row > span,
p,
.empty-rules {
  color: var(--el-text-color-secondary);
}
p {
  margin: 0;
  overflow-wrap: anywhere;
}
.hint {
  margin-bottom: 12px;
  ul {
    margin: 6px 0 0;
    padding-left: 1.5em;
  }
}
.empty-rules {
  display: grid;
  justify-items: center;
  text-align: center;
  gap: 4px;
  padding: 24px 12px;
  border: 1px dashed var(--el-border-color);
  border-radius: 10px;
  background: var(--el-fill-color-lighter);
}
.empty-icon {
  display: flex;
  font-size: 23px;
  margin-bottom: 6px;
}
.quick-map {
  margin-bottom: 10px;
  flex-wrap: wrap;
  gap: 6px;
  .el-button {
    margin: 0;
  }
}
article {
  border: 1px solid var(--el-border-color-light);
  border-radius: 9px;
  margin-bottom: 8px;
  scroll-margin-block: 12px;
  &.expanded {
    background: var(--el-fill-color-lighter);
  }
}
.rule-heading {
  padding: 0 12px;
  .el-button {
    margin: 0;
  }
  button:first-child {
    padding: 12px 0;
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
    flex: 1;
    text-align: left;
    svg {
      flex: none;
    }
    &[aria-expanded="false"] svg {
      transform: rotate(-90deg);
    }
    span {
      overflow-wrap: anywhere;
      color: var(--el-text-color-secondary);
    }
    b {
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      flex-shrink: 0;
      max-width: 55%;
    }
    .pending {
      color: var(--el-color-warning);
    }
  }
}
.rule-body {
  padding: 0 14px 14px;
  display: grid;
  gap: 10px;
}
.mapping {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 10px;
}
.mapping label {
  display: grid;
  gap: 4px;
  min-width: 0;
}
.issue {
  color: var(--el-color-danger);
}
@media (max-width: 740px), (max-height: 520px) {
  .capabilities {
    padding: 16px;
    overflow: visible;
  }
}
@media (max-width: 540px) {
  .mapping {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .tier-options {
    gap: 6px;
  }
  .rule-heading {
    padding: 0 8px;
    gap: 6px;
  }
}
</style>
