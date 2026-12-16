import { Header } from "react-aria-components";
import ChevronDown from "@carbon/icons-react/es/ChevronDown";
import { Dropdown } from "@heroui/react";
import {
  Button,
  MenuItem,
  MenuItemSelectable,
} from "@sortsys/react-components";
import { useState, type ComponentProps, type ReactNode } from "react";
import { uiText } from "~/lib/i18n";
import { Icons } from "~/lib/icons";

type MenuAction =
  | Omit<ComponentProps<typeof MenuItem>, "key" | "defaultSelected" | "hidden">
  | (Omit<
      ComponentProps<typeof MenuItemSelectable>,
      "key" | "defaultSelected" | "hidden"
    > & { selectable: true });

type MenuItemProps = MenuAction & {
  hideIf?: boolean;
  group?: string;
  hint?: string;
};

export function MyDropdown({
  icon: Icon = Icons.DropdownMenu,
  label,
  ariaLabel,
  items,
  menuClassName,
  size = "md",
  kind = "ghost",
  ribbon = false,
}: {
  icon?: React.ComponentType<{ size?: number; "aria-hidden"?: boolean }>;
  label?: ReactNode;
  ariaLabel?: string;
  items: MenuItemProps[];
  menuClassName?: string;
  size?: "sm" | "md";
  kind?: "primary" | "secondary" | "ghost";
  ribbon?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [hint, showHint] = useState("");
  const actions = items
    .map((item, index) => ({ ...item, index }))
    .filter(({ hideIf }) => !hideIf);

  if (!actions.length) {
    return null;
  }

  const accessibleLabel =
    ariaLabel ??
    (typeof label === "string" ? label : uiText("Aktionen", "Actions"));

  const groups = [...new Set(actions.map((item) => item.group))];
  const renderItem = ({
    hideIf: _hidden,
    index,
    group: _group,
    hint,
    ...action
  }: (typeof actions)[number]) => {
    if ("selectable" in action && action.selectable) {
      const { selectable: _selectable, ...props } = action;
      return <MenuItemSelectable key={index} {...props} />;
    }
    return (
      <MenuItem
        key={index}
        {...action}
        {...(hint
          ? {
              "aria-description": hint,
              onHoverStart: () => showHint(hint),
              onFocus: () => showHint(hint),
            }
          : {})}
      />
    );
  };
  return (
    <Dropdown
      isOpen={open}
      onOpenChange={(value) => {
        if (!value) showHint("");
        setOpen(value);
      }}
    >
      <Button
        type="button"
        kind={kind}
        size={ribbon ? "sm" : size}
        renderIcon={ribbon ? undefined : Icon}
        className={ribbon ? "gaeb-icon-button gaeb-ribbon-tool" : undefined}
        aria-label={accessibleLabel}
      >
        {ribbon ? (
          <>
            <Icon size={20} aria-hidden />
            <span>
              {label} <ChevronDown size={12} className="inline" aria-hidden />
            </span>
          </>
        ) : (
          label
        )}
      </Button>
      <Dropdown.Popover placement="bottom end">
        <Dropdown.Menu aria-label={accessibleLabel} className={menuClassName}>
          {groups.length === 1 && !groups[0]
            ? actions.map(renderItem)
            : groups.map((group) => (
                <Dropdown.Section key={group} aria-label={group}>
                  <Header className="px-3 py-1 text-xs font-semibold text-muted">
                    {group}
                  </Header>
                  {actions
                    .filter((action) => action.group === group)
                    .map(renderItem)}
                </Dropdown.Section>
              ))}
        </Dropdown.Menu>
        {actions.some((item) => item.hint) && (
          <p
            className="max-w-72 border-t border-default px-3 py-2 text-xs text-muted"
            role="status"
          >
            {hint || actions[0]?.hint}
          </p>
        )}
      </Dropdown.Popover>
    </Dropdown>
  );
}
