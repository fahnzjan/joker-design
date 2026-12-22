<template>
  <el-icon :size="size">
    <KoiSvgIcon :name="name" width="1em" height="1em" />
  </el-icon>
</template>

<script setup lang="ts">
withDefaults(defineProps<{ name?: string; size?: number | string }>(), {
  name: "Sunny",
  size: 18,
});
</script>
