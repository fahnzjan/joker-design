<template>
  <div class="mira-empty-state" :class="{ 'is-compact': compact }">
    <div class="mira-empty-art" aria-hidden="true">
      <!-- 生成记录插画：日落画框与星芒 -->
      <svg v-if="variant === 'generations'" viewBox="0 0 180 128" fill="none">
        <ellipse cx="90" cy="112" rx="64" ry="8" fill="var(--el-fill-color)" />
        <rect
          x="32"
          y="20"
          width="116"
          height="82"
          rx="14"
          fill="var(--el-bg-color)"
          stroke="var(--el-border-color)"
          stroke-width="1.6"
        />
        <rect x="42" y="30" width="96" height="52" rx="9" fill="var(--el-fill-color-lighter)" />
        <circle cx="114" cy="48" r="10" fill="var(--el-color-primary)" fill-opacity="0.22" />
        <circle cx="114" cy="48" r="6" fill="var(--el-color-primary)" fill-opacity="0.72" />
        <path
          d="M42 74L68 53L88 68L104 58L138 78V73C138 77.97 133.97 82 129 82H51C46.03 82 42 77.97 42 73V74Z"
          fill="var(--el-color-primary)"
          fill-opacity="0.16"
        />
        <rect x="44" y="89" width="46" height="5" rx="2.5" fill="var(--el-border-color)" />
        <rect
          x="98"
          y="89"
          width="26"
          height="5"
          rx="2.5"
          fill="var(--el-color-primary)"
          fill-opacity="0.35"
        />
        <path
          d="M154 22L156.2 27.8L162 30L156.2 32.2L154 38L151.8 32.2L146 30L151.8 27.8L154 22Z"
          fill="var(--el-color-primary)"
          fill-opacity="0.75"
        />
      </svg>

      <img
        v-else-if="variant === 'presets'"
        class="preset-illustration"
        src="@/assets/images/preset-mascot.webp"
        width="1200"
        height="600"
        alt=""
      />

      <!-- 令牌管理插画：密钥卡片与节点连接 -->
      <svg v-else-if="variant === 'tokens'" viewBox="0 0 180 128" fill="none">
        <ellipse cx="90" cy="112" rx="64" ry="8" fill="var(--el-fill-color)" />
        <rect
          x="34"
          y="26"
          width="112"
          height="72"
          rx="14"
          fill="var(--el-bg-color)"
          stroke="var(--el-border-color)"
          stroke-width="1.6"
        />
        <circle
          cx="64"
          cy="62"
          r="14"
          fill="var(--el-color-primary)"
          fill-opacity="0.16"
          stroke="var(--el-color-primary)"
          stroke-width="2"
        />
        <circle cx="64" cy="62" r="4.5" fill="var(--el-color-primary)" />
        <path
          d="M78 62H126M110 62V71M120 62V69"
          stroke="var(--el-color-primary)"
          stroke-width="2.4"
          stroke-linecap="round"
        />
        <rect x="48" y="38" width="32" height="5" rx="2.5" fill="var(--el-border-color)" />
        <rect x="108" y="38" width="24" height="5" rx="2.5" fill="var(--el-fill-color-dark)" />
      </svg>

      <!-- 用户管理插画：账号名片 -->
      <svg v-else-if="variant === 'users'" viewBox="0 0 180 128" fill="none">
        <ellipse cx="90" cy="112" rx="64" ry="8" fill="var(--el-fill-color)" />
        <rect
          x="36"
          y="24"
          width="108"
          height="76"
          rx="14"
          fill="var(--el-bg-color)"
          stroke="var(--el-border-color)"
          stroke-width="1.6"
        />
        <circle
          cx="72"
          cy="54"
          r="13"
          fill="var(--el-color-primary)"
          fill-opacity="0.2"
          stroke="var(--el-color-primary)"
          stroke-width="1.8"
        />
        <path
          d="M51 85C54 74 62 70 72 70C82 70 90 74 93 85"
          stroke="var(--el-color-primary)"
          stroke-width="2"
          stroke-linecap="round"
        />
        <rect x="102" y="46" width="28" height="6" rx="3" fill="var(--el-border-color)" />
        <rect x="102" y="59" width="20" height="6" rx="3" fill="var(--el-fill-color-dark)" />
        <rect
          x="102"
          y="72"
          width="26"
          height="6"
          rx="3"
          fill="var(--el-color-primary)"
          fill-opacity="0.28"
        />
      </svg>

      <!-- 筛选无结果插画：放大镜与列表 -->
      <svg v-else viewBox="0 0 180 128" fill="none">
        <ellipse cx="90" cy="112" rx="64" ry="8" fill="var(--el-fill-color)" />
        <rect
          x="34"
          y="22"
          width="96"
          height="74"
          rx="13"
          fill="var(--el-bg-color)"
          stroke="var(--el-border-color)"
          stroke-width="1.6"
        />
        <rect x="48" y="38" width="54" height="6" rx="3" fill="var(--el-border-color)" />
        <rect x="48" y="52" width="42" height="6" rx="3" fill="var(--el-fill-color-dark)" />
        <rect x="48" y="66" width="48" height="6" rx="3" fill="var(--el-fill-color-dark)" />
        <circle
          cx="122"
          cy="68"
          r="20"
          fill="var(--el-bg-color)"
          stroke="var(--el-color-primary)"
          stroke-width="2.4"
        />
        <circle cx="122" cy="68" r="12" fill="var(--el-color-primary)" fill-opacity="0.14" />
        <path
          d="M137 83L149 95"
          stroke="var(--el-color-primary)"
          stroke-width="3"
          stroke-linecap="round"
        />
      </svg>
    </div>

    <div class="mira-empty-title">{{ title }}</div>
    <p v-if="description" class="mira-empty-desc">{{ description }}</p>
    <div v-if="$slots.default" class="mira-empty-actions">
      <slot></slot>
    </div>
  </div>
</template>

<script setup lang="ts">
withDefaults(
  defineProps<{
    variant?: "generations" | "presets" | "tokens" | "users" | "search";
    title?: string;
    description?: string;
    compact?: boolean;
  }>(),
  {
    variant: "search",
    title: "暂无数据",
    description: "",
    compact: false,
  },
);
</script>

<style lang="scss" scoped>
.mira-empty-state {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  text-align: center;
  padding: 40px 20px;
  min-height: 240px;

  &.is-compact {
    min-height: 168px;
    padding: 20px 16px;

    .mira-empty-art svg {
      width: 128px;
      height: 92px;
    }
  }
}

.mira-empty-art {
  margin-bottom: 12px;

  svg {
    width: 164px;
    height: 116px;
    display: block;
  }
}

.preset-illustration {
  display: block;
  width: min(540px, 66dvh);
  max-width: 100%;
  height: auto;
  /* 收紧原图上下的透明区域，保持纸卷与标题的间距。 */
  aspect-ratio: 5 / 2;
  object-fit: cover;
  user-select: none;
}

html.dark .preset-illustration {
  filter: brightness(0.93) saturate(0.94);
}

.mira-empty-title {
  font-size: 15px;
  font-weight: 600;
  color: var(--el-text-color-primary);
}

.mira-empty-desc {
  margin: 6px 0 0;
  max-width: 420px;
  font-size: 13px;
  line-height: 1.6;
  color: var(--el-text-color-secondary);
}

.mira-empty-actions {
  margin-top: 16px;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
}
</style>
