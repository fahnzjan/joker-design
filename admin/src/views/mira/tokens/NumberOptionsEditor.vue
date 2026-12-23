<template>
  <div class="number-options">
    <div class="heading">
      <span>{{ label }}（{{ unit }}）</span>
      <el-segmented
        :model-value="Array.isArray(modelValue) ? '指定值' : '范围'"
        :options="['指定值', '范围']"
        :disabled="disabled"
        :aria-label="label + '设置方式'"
        @change="switchMode"
      />
    </div>
    <el-select
      v-if="Array.isArray(modelValue)"
      :model-value="modelValue"
      :aria-label="label"
      multiple
      filterable
      :disabled="disabled"
      placeholder="请选择可用值"
      @update:model-value="emit('update:modelValue', $event)"
    >
      <el-option v-for="n in limit" :key="n" :value="n" :label="n + ' ' + unit" />
    </el-select>
    <div v-else class="bounds">
      <label v-for="field in fields" :key="field.key">
        {{ field.name }}
        <el-input-number
          :model-value="modelValue[field.key]"
          :min="1"
          :max="limit"
          :precision="0"
          :disabled="disabled"
          controls-position="right"
          :aria-label="label + field.name"
          @update:model-value="updateRange(field.key, $event)"
        />
      </label>
    </div>
  </div>
</template>

<script setup lang="ts">
import type { NumberOptions } from "@/api/mira/index.ts";

const props = defineProps<{
  label: string;
  unit: string;
  limit: number;
  disabled?: boolean;
  modelValue: NumberOptions;
}>();
const emit = defineEmits<{ "update:modelValue": [value: NumberOptions] }>();
const fields = [
  { key: "min", name: "最小值" },
  { key: "max", name: "最大值" },
  { key: "step", name: "步长" },
] as const;

function updateRange(key: "min" | "max" | "step", value: number | undefined) {
  if (!Array.isArray(props.modelValue))
    emit("update:modelValue", { ...props.modelValue, [key]: value ?? 0 });
}

function switchMode() {
  const config = props.modelValue;
  if (Array.isArray(config)) {
    const values = [...config].sort((a, b) => a - b);
    const gap = values.length > 1 ? values[1] - values[0] : 1;
    const step = values.every((n, i) => i === 0 || n - values[i - 1] === gap) ? gap : 1;
    emit("update:modelValue", {
      min: values[0] ?? 1,
      max: values[values.length - 1] ?? props.limit,
      step,
    });
  } else {
    const { min, max, step } = config;
    const values: number[] = [];
    if (min > 0 && max <= props.limit && step > 0) {
      for (let n = min; n <= max; n += step) values.push(n);
    }
    emit("update:modelValue", values);
  }
}
</script>

<style scoped>
.number-options,
.bounds,
label {
  display: grid;
  gap: 6px;
  min-width: 0;
}
.heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.bounds {
  grid-template-columns: repeat(3, minmax(0, 1fr));
}
.bounds .el-input-number {
  width: 100%;
}
</style>
