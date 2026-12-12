'use client';

import { useMemo, useTransition } from 'react';
import { Monitor, Moon, Sun } from 'lucide-react';
import { useTheme } from 'next-themes';
import {
  DropdownMenu,
  DropdownMenuRadioGroup,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { useIsHydrated } from '@/hooks/useIsHydrated';
import { HeaderControl, HeaderDropdown, HeaderDropdownLabel, HeaderMenuOption } from './HeaderMenu';

const themeOptions = [
  {
    value: 'system',
    label: 'System',
    icon: Monitor,
  },
  {
    value: 'light',
    label: 'Light',
    icon: Sun,
  },
  {
    value: 'dark',
    label: 'Dark',
    icon: Moon,
  },
] as const;

export function ThemeToggle() {
  const { theme, setTheme, resolvedTheme, systemTheme } = useTheme();
  const isHydrated = useIsHydrated();
  const [, startTransition] = useTransition();

  const activeTheme = isHydrated ? theme ?? 'system' : 'system';
  const appearance = isHydrated ? resolvedTheme ?? systemTheme ?? 'light' : 'light';
  const StatusIcon = appearance === 'dark' ? Moon : Sun;
  const systemLabel = systemTheme === 'dark' ? 'Dark' : 'Light';

  const triggerLabel = useMemo(() => {
    if (!isHydrated) return 'Appearance';
    if (activeTheme === 'system') {
      return `Appearance: system (${systemLabel.toLowerCase()})`;
    }

    return `Appearance: ${activeTheme}`;
  }, [activeTheme, isHydrated, systemLabel]);

  const selectTheme = (appearance: (typeof themeOptions)[number]['value']) => {
    setTheme(appearance);
    startTransition(async () => {
      try {
        await fetch('/api/preferences/appearance', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ appearance }),
        });
      } catch {
        // next-themes still preserves the local preference if cookie sync fails.
      }
    });
  };

  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <HeaderControl aria-label={triggerLabel} title={triggerLabel}>
          <StatusIcon className="size-4" aria-hidden="true" />
        </HeaderControl>
      </DropdownMenuTrigger>
      <HeaderDropdown aria-label="Appearance">
        <HeaderDropdownLabel>Appearance</HeaderDropdownLabel>
        <DropdownMenuRadioGroup
          className="pt-1"
          value={activeTheme}
          onValueChange={(value) => {
            const option = themeOptions.find((option) => option.value === value);
            if (option && value !== activeTheme) selectTheme(option.value);
          }}
        >
          {themeOptions.map(({ value, label, icon: OptionIcon }) => (
            <HeaderMenuOption key={value} value={value} textValue={label}>
              <OptionIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
              <span className="min-w-0 flex-1">{label}</span>
              {value === 'system' && isHydrated ? (
                <span className="text-xs text-muted-foreground">
                  {systemLabel}
                </span>
              ) : null}
            </HeaderMenuOption>
          ))}
        </DropdownMenuRadioGroup>
      </HeaderDropdown>
    </DropdownMenu>
  );
}
