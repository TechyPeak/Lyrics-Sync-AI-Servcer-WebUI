export const APPEARANCE_STORAGE_KEY = "lyrics-sync-appearance";

export type AppearanceMode = "system" | "light" | "dark";

export const APPEARANCE_MODES: readonly AppearanceMode[] = [
  "system",
  "light",
  "dark",
];

export function isAppearanceMode(value: unknown): value is AppearanceMode {
  return APPEARANCE_MODES.includes(value as AppearanceMode);
}

export function readAppearancePreference(storage?: Storage | null): AppearanceMode {
  try {
    const saved = storage?.getItem(APPEARANCE_STORAGE_KEY);
    return isAppearanceMode(saved) ? saved : "system";
  } catch {
    return "system";
  }
}

export function applyAppearance(mode: AppearanceMode, root?: HTMLElement): void {
  const element = root ?? document.documentElement;
  if (mode === "system") {
    element.removeAttribute("data-theme");
  } else {
    element.setAttribute("data-theme", mode);
  }
}

export function persistAppearance(
  mode: AppearanceMode,
  storage?: Storage | null
): void {
  try {
    storage?.setItem(APPEARANCE_STORAGE_KEY, mode);
  } catch {
    // Private browsing or disabled storage should not block theme switching.
  }
}

export function appearanceLabel(mode: AppearanceMode): string {
  return mode[0].toUpperCase() + mode.slice(1);
}
