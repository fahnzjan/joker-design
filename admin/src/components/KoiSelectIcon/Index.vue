<template>
  <el-popover
    placement="bottom-start"
    v-model:visible="visible"
    :disabled="disabled"
    :width="widthPopover"
    trigger="click"
  >
    <template #reference>
      <el-input
        :style="{ width: width ? width + 'px' : '100%' }"
        v-model="inputValue"
        placeholder="请选择图标"
        :disabled="disabled"
        :autofocus="false"
        clearable
      >
        <template #append>
          <KoiGlobalIcon :name="modelValue" v-if="modelValue" />
          <span v-else></span>
        </template>
      </el-input>
    </template>
    <template #default>
      <div class="koi-select-icon-panel">
        <el-input
          v-model="searchText"
          placeholder="搜索 Tabler 图标"
          clearable
          class="koi-select-icon-search"
        >
          <template #prefix>
            <el-icon class="el-input__icon"><icons.Search /></el-icon>
          </template>
        </el-input>
        <el-scrollbar max-height="260px">
          <div v-if="paginatedIcons.length" class="flex flex-wrap koi-select-icon-grid">
            <div v-for="iconItem in paginatedIcons" :key="iconItem" class="m-1">
              <el-button :title="iconItem" @click="handleIconSelect(iconItem)">
                <KoiGlobalIcon :name="iconItem" size="18" />
              </el-button>
            </div>
          </div>
          <el-empty v-else description="无匹配图标" :image-size="64" />
        </el-scrollbar>
        <el-pagination
          v-if="filteredTotal > 0"
          class="koi-select-icon-pagination"
          layout="total, prev, pager, next"
          :total="filteredTotal"
          :page-size="pageSize"
          :current-page="currentPage"
          size="small"
          background
          @current-change="currentPage = $event"
        />
      </div>
    </template>
  </el-popover>
</template>

<script lang="ts" setup>
import { ref, computed, watch } from "vue";
import * as icons from "@/icons";

interface ISelectIconProps {
  modelValue?: string;
  width?: string;
  widthPopover?: string;
  disabled?: boolean;
  /** 每页图标数量 */
  pageSize?: number;
}
const props = withDefaults(defineProps<ISelectIconProps>(), {
  widthPopover: "420",
  modelValue: "",
  disabled: false,
  pageSize: 48,
});

const iconNames = Object.keys(icons).sort();

const emit = defineEmits(["update:modelValue"]);
const visible = ref(false);
const searchText = ref("");
const currentPage = ref(1);

const inputValue = computed({
  get() {
    return props.modelValue;
  },
  set(value: string) {
    !value && emit("update:modelValue", value);
  },
});

const filteredIcons = computed(() => {
  const q = searchText.value.trim().toLowerCase();
  if (!q) return iconNames;
  return iconNames.filter((name) => name.toLowerCase().includes(q));
});

const filteredTotal = computed(() => filteredIcons.value.length);

const paginatedIcons = computed(() => {
  const start = (currentPage.value - 1) * props.pageSize;
  return filteredIcons.value.slice(start, start + props.pageSize);
});

watch(searchText, () => {
  currentPage.value = 1;
});

watch(visible, (v) => {
  if (!v) {
    searchText.value = "";
    currentPage.value = 1;
  }
});

watch(filteredTotal, (total) => {
  const maxPage = Math.max(1, Math.ceil(total / props.pageSize) || 1);
  if (currentPage.value > maxPage) currentPage.value = maxPage;
});

const handleIconSelect = (iconItem: string) => {
  visible.value = false;
  emit("update:modelValue", iconItem);
};
</script>

<style lang="scss" scoped>
.koi-select-icon-panel {
  min-width: 0;
}

.koi-select-icon-search {
  margin-bottom: 8px;
}

.koi-select-icon-grid {
  min-height: 48px;
}

.koi-select-icon-pagination {
  margin-top: 10px;
  justify-content: flex-end;

  :deep(.el-pagination__sizes),
  :deep(.el-pagination__jump) {
    display: none;
  }
}
</style>
