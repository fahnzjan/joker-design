<template>
  <el-container class="layout-vertical">
    <Sidebar />
    <el-container class="min-w-0">
      <el-header class="layout-header"><Header /></el-header>
      <Main tabs-in-header />
    </el-container>
  </el-container>
</template>

<script setup lang="ts">
import Sidebar from "@/layouts/components/Menu/Sidebar.vue";
import Header from "@/layouts/components/Header/index.vue";
import Main from "@/layouts/components/Main/index.vue";
</script>

<style lang="scss" scoped>
.layout-vertical {
  height: 100dvh;
  overflow: hidden;
}
.layout-header {
  height: $aside-header-height;
  background: var(--el-header-bg-color);
}
</style>
