<template>
  <section class="parameters" aria-label="请求与响应参数">
    <div class="heading">
      <strong>请求与响应参数</strong>
      <el-button v-if="error" link type="primary" @click="load">重试</el-button>
    </div>
    <p v-if="loading">正在读取参数…</p>
    <p v-else-if="error" role="alert">{{ error }}</p>
    <template v-else>
      <p>鉴权信息和链接已隐藏，媒体文件仅显示摘要。</p>
      <template v-for="{ label, exchange } in stages" :key="label">
        <div v-if="exchange" class="stage">
          <div class="heading">
            <strong>{{ label }}</strong>
            <span v-if="exchange.http">HTTP {{ exchange.http }}</span>
          </div>
          <code>{{ exchange.method }} {{ exchange.path }} {{ exchange.content_type }}</code>
          <div v-for="field in fields" :key="field.key">
            <div class="heading">
              <span>{{ field.label }}</span>
              <el-button
                v-if="exchange[field.key]"
                link
                size="small"
                type="primary"
                @click="copy(exchange[field.key]!)"
                >复制{{ field.label }}</el-button
              >
            </div>
            <pre v-if="exchange[field.key]" tabindex="0">{{ exchange[field.key] }}</pre>
            <p v-else-if="field.key === 'request' && exchange.method === 'GET'">
              任务编号在请求路径中，无请求体。
            </p>
            <p v-else>{{ exchange.error || (exchange.http ? "响应体为空" : "尚未收到响应") }}</p>
          </div>
        </div>
      </template>
      <div v-if="!parameters.submit" class="stage">
        <p>这条记录没有保存完整的提交参数，以下仅列出已归档的字段。</p>
        <div v-for="item in archived" :key="item.label">
          <div class="heading">{{ item.label }}</div>
          <pre v-if="item.text !== '{}'" tabindex="0">{{ item.text }}</pre>
          <p v-else>未记录</p>
        </div>
      </div>
    </template>
  </section>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import {
  getGenerationParameters,
  type GenerationParameters,
  type MiraGenerationRecord,
} from "@/api/mira/index.ts";
import { koiMsgSuccess, koiMsgWarning } from "@/utils/koi.ts";

const props = defineProps<{ record: MiraGenerationRecord }>();
const parameters = ref<GenerationParameters>({});
const stages = computed(() => [
  { label: "提交任务", exchange: parameters.value.submit },
  { label: "最近一次查询", exchange: parameters.value.query },
]);
const fields = [
  { key: "request", label: "请求参数" },
  { key: "response", label: "响应参数" },
] as const;
const archived = computed(() => {
  const r = props.record;
  return [
    {
      label: "请求参数（部分）",
      data: {
        model: r.model,
        prompt: r.prompt || undefined,
        size: r.size || undefined,
        ratio: r.ratio,
        resolution: r.request_resolution,
        quality: r.request_quality,
        seconds: r.seconds,
      },
    },
    {
      label: "响应参数（部分）",
      data: {
        task_id: r.task_id,
        receipt: r.receipt,
        last_query: r.last_query,
        quality: r.quality,
        usage: r.usage,
        error: r.error,
      },
    },
  ].map(({ label, data }) => ({ label, text: JSON.stringify(data, null, 2) }));
});

const loading = ref(true);
const error = ref("");
const controller = new AbortController();
onBeforeUnmount(() => controller.abort());
async function load() {
  loading.value = true;
  error.value = "";
  try {
    parameters.value = await getGenerationParameters(props.record, controller.signal);
  } catch (err) {
    if (!controller.signal.aborted)
      error.value = err instanceof Error ? err.message : "参数读取失败";
  } finally {
    loading.value = false;
  }
}
onMounted(load);

async function copy(text: string) {
  try {
    await navigator.clipboard.writeText(text);
    koiMsgSuccess("参数已复制");
  } catch {
    koiMsgWarning("复制失败，请选中参数手动复制");
  }
}
</script>

<style scoped>
.parameters {
  margin-top: 20px;
  font-size: 13px;
  overflow-wrap: anywhere;
}
.heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  min-height: 28px;
}
p,
code {
  margin: 4px 0;
  color: var(--el-text-color-secondary);
  line-height: 1.6;
}
.stage {
  margin-top: 14px;
  border-top: 1px solid var(--el-border-color-lighter);
  padding-top: 10px;
}
.stage > div {
  margin-top: 6px;
}
pre {
  margin: 0;
  padding: 12px;
  max-height: 320px;
  overflow: auto;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  user-select: text;
  border-radius: 6px;
  background: var(--el-fill-color-light);
  font:
    12px/1.6 ui-monospace,
    monospace;
}
</style>
