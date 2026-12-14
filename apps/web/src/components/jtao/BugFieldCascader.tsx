import { Menu as MenuPrimitive } from "@base-ui/react/menu";
import { foldSearchText } from "@t3tools/shared/path";
import { useGT } from "gt-react";
import { CheckIcon, ChevronDownIcon } from "lucide-react";
import { useState } from "react";

import { Button } from "../ui/button";
import {
  Menu,
  MenuItem,
  MenuPopup,
  MenuSearchInput,
  MenuSub,
  MenuSubPopup,
  MenuSubTrigger,
  MenuTrigger,
} from "../ui/menu";
import type { BugFieldOption } from "./bugTypes";

interface OptionListProps {
  readonly options: readonly BugFieldOption[];
  readonly value: string;
  readonly onChange: (id: string) => void;
}

function OptionList({ options, value, onChange }: OptionListProps) {
  return options.map((option) =>
    option.children?.length ? (
      <MenuSub key={option.id}>
        <MenuSubTrigger>
          <span className="wrap-anywhere">{option.label}</span>
        </MenuSubTrigger>
        <MenuSubPopup>
          <OptionList options={option.children} value={value} onChange={onChange} />
        </MenuSubPopup>
      </MenuSub>
    ) : (
      <MenuItem key={option.id} onClick={() => onChange(option.id)}>
        <span className="flex-1 wrap-anywhere">{option.label}</span>
        {value === option.id && <CheckIcon aria-hidden />}
      </MenuItem>
    ),
  );
}

export function BugFieldCascader({
  id,
  options,
  leaves,
  value,
  onChange,
  onBlur,
  disabled,
  invalid,
}: OptionListProps & {
  readonly id: string;
  readonly leaves: readonly BugFieldOption[];
  readonly onBlur: () => void;
  readonly disabled: boolean;
  readonly invalid: boolean;
}) {
  const gt = useGT();
  const [query, setQuery] = useState("");
  const selected = leaves.find((leaf) => leaf.id === value);
  const needle = foldSearchText(query.trim());
  const visible = needle
    ? leaves.filter((leaf) => foldSearchText(leaf.label).includes(needle))
    : options;

  return (
    <MenuPrimitive.FilterProvider filter={null}>
      <Menu
        onOpenChange={(open) => {
          if (!open) {
            setQuery("");
            onBlur();
          }
        }}
      >
        <MenuTrigger
          id={id}
          render={<Button variant="outline" size="multiline" />}
          disabled={disabled}
          aria-invalid={invalid || undefined}
          aria-describedby={invalid ? `${id}-hint` : `${id}-value`}
          onBlur={(event) => {
            if (event.currentTarget.getAttribute("aria-expanded") !== "true") onBlur();
          }}
        >
          <span id={`${id}-value`} className="min-w-0 flex-1 text-start wrap-anywhere">
            {selected?.label ?? (
              <span className="text-muted-foreground">{gt`Select an option`}</span>
            )}
          </span>
          <ChevronDownIcon aria-hidden />
        </MenuTrigger>
        <MenuPopup align="start">
          <MenuSearchInput
            autoFocus
            render={<MenuPrimitive.Input />}
            aria-label={gt`Search options`}
            placeholder={gt`Search options`}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
          <MenuPrimitive.List>
            {visible.length ? (
              <OptionList options={visible} value={value} onChange={onChange} />
            ) : (
              <MenuItem disabled>{gt`No results found.`}</MenuItem>
            )}
          </MenuPrimitive.List>
        </MenuPopup>
      </Menu>
    </MenuPrimitive.FilterProvider>
  );
}
