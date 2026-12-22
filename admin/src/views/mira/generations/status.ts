export function statusMeta(status: string) {
  switch (status) {
    case "completed":
      return { label: "成功", type: "success" } as const;
    case "failed":
    case "unknown":
      return { label: "失败", type: "danger" } as const;
    default:
      return { label: "生成中", type: "warning" } as const;
  }
}
