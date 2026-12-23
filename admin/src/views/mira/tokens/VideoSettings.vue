<template>
  <section class="video-settings">
    <header>
      <strong>视频生成</strong>
      <el-button v-if="!video" link @click="start()">手动配置</el-button>
      <el-button v-else link type="primary" @click="editing = !editing">
        {{ editing ? "收起参数" : "查看或修改参数" }}
      </el-button>
    </header>
    <template v-if="video">
      <strong>{{ video.provider }} · #{{ video.listing }}</strong>
      <p>
        {{ durationLabel(video) }} · {{ video.resolutions.join(" / ") }} ·
        {{ video.ratios.join("、") }}
      </p>
      <p v-if="video.protocol?.reference === 'reference_videos'">
        支持参考视频，片段重拍需配置公网 HTTPS 地址。
      </p>
    </template>
    <p v-else-if="hasPresets">选择上方的商家即可自动填写视频协议。</p>
    <p v-else-if="!routes.length">暂未识别到完整的视频协议，可刷新模型列表后重试。</p>
    <div v-if="routes.length && !video && !hasPresets">
      <el-button v-for="route in routes" :key="route.listing" plain @click="start(route)">
        套用 {{ route.provider }} · #{{ route.listing }}
      </el-button>
    </div>
    <template v-if="video && video.protocol && editing">
      <div class="fields">
        <label>商家名称<el-input v-model.trim="video.provider" maxlength="40" /></label>
        <label
          >SubRouter 线路编号
          <el-input
            v-model.trim="video.listing"
            maxlength="15"
            placeholder="模型详情页地址中的数字"
            @input="model.video_route = video.listing"
          />
        </label>
      </div>
      <NumberOptionsEditor
        label="生成时长"
        unit="秒"
        :limit="60"
        :model-value="video.durations ?? { min: video.min, max: video.max, step: 1 }"
        @update:model-value="setDurations"
      />
      <label
        >分辨率（区分大小写）<el-input-tag
          v-model="video.resolutions"
          placeholder="输入 720p 后按回车添加"
      /></label>
      <label
        >画幅<el-input-tag v-model="video.ratios" placeholder="输入 16:9 后按回车添加"
      /></label>
      <div class="fields">
        <label
          >默认时长
          <el-select v-model="video.defaultSeconds" clearable placeholder="自动">
            <el-option
              v-for="n in supportedSeconds(video)"
              :key="n"
              :value="n"
              :label="n + ' 秒'"
            />
          </el-select>
        </label>
        <label
          >默认分辨率
          <el-select v-model="video.defaultResolution" clearable placeholder="自动">
            <el-option v-for="value in video.resolutions" :key="value" :value="value" />
          </el-select>
        </label>
        <label
          >默认画幅
          <el-select v-model="video.defaultRatio" clearable placeholder="自动">
            <el-option v-for="value in video.ratios" :key="value" :value="value" />
          </el-select>
        </label>
      </div>
      <div class="fields">
        <label
          >请求格式
          <el-select v-model="video.protocol.format" @change="clearReference">
            <el-option label="JSON" value="json" />
            <el-option label="Multipart 表单" value="multipart" />
          </el-select>
        </label>
        <label
          >画幅字段
          <el-select v-model="video.protocol.ratio">
            <el-option v-for="key in ['size', 'ratio', 'aspect_ratio']" :key="key" :value="key" />
          </el-select>
        </label>
        <label
          >时长字段
          <el-select v-model="video.protocol.duration">
            <el-option value="seconds" /><el-option value="duration" />
          </el-select>
        </label>
        <label
          >音频
          <el-select
            :model-value="video.protocol.audio || (video.fixed_audio ? 'fixed' : 'none')"
            @change="setAudio"
          >
            <el-option label="不传音频参数" value="none" />
            <el-option label="始终带音轨" value="fixed" />
            <el-option label="开关 · generate_audio" value="generate_audio" />
            <el-option label="开关 · audio" value="audio" />
          </el-select>
        </label>
      </div>
      <label
        >片段重拍 · 参考视频输入
        <el-select
          v-model="video.protocol.reference"
          clearable
          placeholder="不支持片段重拍"
          @clear="clearReference"
        >
          <el-option
            v-if="video.protocol.format === 'json'"
            label="reference_videos · 临时 HTTPS 链接数组"
            value="reference_videos"
          />
          <template v-else>
            <el-option label="reference_video · MP4 文件" value="reference_video" />
            <el-option label="input_reference · MP4 文件" value="input_reference" />
          </template>
        </el-select>
      </label>
      <p>仅在商家明确支持对应字段传入 MP4 时启用。链接模式需配置 MIRA_VIDEO_REFERENCE_BASE。</p>
      <el-checkbox v-if="video.protocol.format === 'json'" v-model="video.protocol.string_duration"
        >时长按字符串发送</el-checkbox
      >
      <label
        >完成后读取
        <el-select v-model="video.protocol.result" @change="setResult">
          <el-option value="task_result.videos[0].url" />
          <el-option value="video_url" />
          <el-option label="仅使用 /content 下载" value="content" />
        </el-select>
      </label>
      <el-checkbox v-model="video.protocol.task_id">缺少 id 时使用 task_id</el-checkbox>
      <el-checkbox v-if="video.protocol.result !== 'content'" v-model="video.protocol.content"
        >优先使用 /content 下载</el-checkbox
      >
      <a
        v-if="/^[1-9]\d*$/.test(video.listing)"
        :href="'https://subrouter.ai/models/' + video.listing"
        target="_blank"
        rel="noopener noreferrer"
        >核对商家说明 ↗</a
      >
      <p>移除或更换线路会影响未完成任务的查询。如需暂停新提交，请取消「开放使用」。</p>
      <el-button link type="danger" @click="clear">移除协议</el-button>
    </template>
  </section>
</template>

<script setup lang="ts">
import { computed, ref, toRef } from "vue";
import type { MiraModel, NumberOptions, VideoRoute } from "@/api/mira/index.ts";
import NumberOptionsEditor from "./NumberOptionsEditor.vue";
import { supportedSeconds } from "./rule-issues";
import { durationLabel } from "./inventory";

const props = defineProps<{
  model: MiraModel;
  routes: VideoRoute[];
  listing?: number;
  merchant?: string;
  hasPresets?: boolean;
}>();
const model = toRef(props, "model");
const video = computed(() => model.value.video_profile);
const editing = ref(false);

function setDurations(value: NumberOptions) {
  const v = video.value;
  if (!v) return;
  v.durations = value;
  if (Array.isArray(value)) {
    if (!value.length) return;
    v.min = Math.min(...value);
    v.max = Math.max(...value);
  } else {
    v.min = value.min;
    v.max = value.max;
  }
}

function start(route?: VideoRoute) {
  const v: VideoRoute = route
    ? JSON.parse(JSON.stringify(route))
    : {
        listing: String(props.listing ?? ""),
        provider: props.merchant || "",
        model: model.value.id,
        min: 5,
        max: 5,
        resolutions: [],
        ratios: [],
        audio: false,
        protocol: {
          format: "json",
          duration: "seconds",
          ratio: "size",
          result: "task_result.videos[0].url",
        },
      };
  model.value.video_route = v.listing;
  model.value.video_profile = v;
  editing.value = !route;
}
function clear() {
  delete model.value.video_profile;
  model.value.video_route = "off";
}
function clearReference() {
  if (video.value) delete video.value.protocol.reference;
}
function setAudio(field: "audio" | "generate_audio" | "fixed" | "none") {
  const v = video.value;
  if (!v) return;
  v.fixed_audio = field === "fixed";
  v.audio = field === "audio" || field === "generate_audio";
  if (field === "fixed" || field === "none") delete v.protocol.audio;
  else v.protocol.audio = field;
}
function setResult(value: string) {
  if (video.value && value === "content") video.value.protocol.content = true;
}
</script>

<style scoped>
.video-settings {
  display: grid;
  gap: 12px;
  padding: 16px;
  border: 1px solid var(--el-border-color);
  border-radius: 10px;
  margin-bottom: 14px;
}
header {
  display: flex;
  align-items: center;
  justify-content: space-between;
}
p {
  margin: 0;
  color: var(--el-text-color-secondary);
}
.fields {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(200px, 100%), 1fr));
  gap: 12px;
}
label {
  display: grid;
  min-width: 0;
  gap: 4px;
}
:deep(.el-input-number) {
  width: 100%;
}
a {
  color: var(--el-color-primary);
}
</style>
