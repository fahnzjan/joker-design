import type { ReactNode } from "react";

export type SelectValue = string | number;

export interface SelectOption<V extends SelectValue = SelectValue> {
  label: ReactNode;
  value: V;
  disabled?: boolean | undefined;
}

export interface SelectOptionGroup<V extends SelectValue = SelectValue> {
  /** 分组标题 */
  label: ReactNode;
  /** 组内的选项 */
  options: readonly SelectOption<V>[];
}

export type SelectOptionItem<V extends SelectValue = SelectValue> =
  | SelectOption<V>
  | SelectOptionGroup<V>;

export const isGroup = <V extends SelectValue>(
  item: SelectOptionItem<V>,
): item is SelectOptionGroup<V> => "options" in item;

/** 把分组摊平成单个选项的列表 */
export function flattenOptions<V extends SelectValue>(
  options: readonly SelectOptionItem<V>[],
): SelectOption<V>[] {
  return options.flatMap((item) => (isGroup(item) ? [...item.options] : [item]));
}
