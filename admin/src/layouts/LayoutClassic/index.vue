<template>
  <el-container class="layout-container">
    <el-header class="layout-header">
      <Header class="header m-l-8px"></Header>
    </el-header>
    <el-container class="layout-container-aside">
      <Sidebar />
      <el-container class="flex flex-col">
        <!-- 路由页面 -->
        <Main tabs-in-header />
      </el-container>
    </el-container>
  </el-container>
</template>

<script setup lang="ts">
import Sidebar from "@/layouts/components/Menu/Sidebar.vue";
import Header from "@/layouts/components/Header/index.vue";
import Main from "@/layouts/components/Main/index.vue";
</script>

<style lang="scss" scoped>
.layout-container {
  display: flex;
  flex-direction: column;
  width: 100vw;
  height: 100vh;
  overflow: hidden;
  .layout-container-aside {
    flex: 1;
    min-height: 0;
    overflow: hidden;
  }
  .layout-header {
    display: flex;
    height: $aside-header-height;
    overflow: hidden;
    background-color: var(--el-header-bg-color);
    .header {
      flex-grow: 1; // 占满剩余空间
      overflow: hidden; // 处理溢出内容
      white-space: nowrap; // 防止换行
    }
  }
}
</style>
