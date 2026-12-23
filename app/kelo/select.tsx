"use client";

// Adapted from @kelo-ui/react's PlainSelect (packages/ui/src/select).
// Keep Kelo's grouped list, indicator and keyboard behavior, with the studio's
// compact triggers. Base UI handles uncontrolled fields and native form values.
import { Select as BaseSelect } from "@base-ui/react/select";
import { Check as CheckIcon, ChevronDown as ChevronDownIcon } from "lucide-react";
import { useRef, type ReactNode, type HTMLAttributes } from "react";
import {
  flattenOptions,
  isGroup,
  type SelectOption,
  type SelectOptionItem,
  type SelectValue,
} from "./select-options";
import styles from "./select.module.css";

type SelectProps<V extends SelectValue> = Omit<
  HTMLAttributes<HTMLButtonElement>,
  "children" | "onChange" | "defaultValue" | "placeholder"
> & {
  options: readonly SelectOptionItem<V>[];
  placeholder?: ReactNode;
  disabled?: boolean;
  name?: string;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  icon?: ReactNode;
  displayValue?: ReactNode;
  hideChevron?: boolean;
  value?: V | null;
  defaultValue?: V;
  onChange?: (value: V) => void;
};

export function Select<V extends SelectValue>(props: SelectProps<V>) {
  const {
    options,
    placeholder = "请选择",
    disabled,
    name,
    open,
    onOpenChange,
    value,
    defaultValue,
    onChange,
    className = "kelo-select",
    icon,
    displayValue,
    hideChevron,
    ...rest
  } = props;
  const container = useRef<HTMLElement | null>(null);
  const flat = flattenOptions(options);
  const renderOption = (option: SelectOption<V>, inGroup: boolean) => (
    <BaseSelect.Item
      key={String(option.value)}
      value={option.value}
      disabled={option.disabled}
      title={typeof option.label === "string" ? option.label : undefined}
      className={inGroup ? styles.groupItem : styles.item}
    >
      <BaseSelect.ItemText className={styles.itemText}>{option.label}</BaseSelect.ItemText>
      <BaseSelect.ItemIndicator className={styles.indicator}>
        <CheckIcon size={14} />
      </BaseSelect.ItemIndicator>
    </BaseSelect.Item>
  );

  return (
    <BaseSelect.Root<V>
      items={flat}
      value={value}
      defaultValue={defaultValue}
      disabled={disabled}
      name={name}
      modal={false}
      open={open}
      onOpenChange={onOpenChange}
      onValueChange={(next) => {
        if (next != null) onChange?.(next);
      }}
    >
      <BaseSelect.Trigger
        {...rest}
        ref={(trigger) => {
          // Portals outside a modal dialog are inert, and sit below native popovers.
          container.current = trigger?.closest<HTMLElement>("dialog, [popover]") ?? null;
        }}
        className={className}
      >
        {icon}
        <BaseSelect.Value className={styles.value} placeholder={placeholder}>
          {displayValue}
        </BaseSelect.Value>
        {!hideChevron && (
          <BaseSelect.Icon className={styles.icon}>
            <ChevronDownIcon size={14} />
          </BaseSelect.Icon>
        )}
      </BaseSelect.Trigger>
      <BaseSelect.Portal container={container} className={styles.portal}>
        <BaseSelect.Positioner
          align="start"
          className={styles.positioner}
          positionMethod="fixed"
          sideOffset={4}
          alignItemWithTrigger={false}
        >
          <BaseSelect.Popup className={styles.popup}>
            <BaseSelect.List className={styles.list}>
              {flat.length === 0 ? (
                <div className={styles.empty}>暂无数据</div>
              ) : (
                options.map((entry, index) =>
                  isGroup(entry) ? (
                    <BaseSelect.Group key={`group-${index}`}>
                      <BaseSelect.GroupLabel className={styles.groupLabel}>
                        {entry.label}
                      </BaseSelect.GroupLabel>
                      {entry.options.map((option) => renderOption(option, true))}
                    </BaseSelect.Group>
                  ) : (
                    renderOption(entry, false)
                  ),
                )
              )}
            </BaseSelect.List>
          </BaseSelect.Popup>
        </BaseSelect.Positioner>
      </BaseSelect.Portal>
    </BaseSelect.Root>
  );
}
