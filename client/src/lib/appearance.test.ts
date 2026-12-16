import { describe, expect, it } from "vitest";
import {
  APPEARANCE_STORAGE_KEY,
  appearanceLabel,
  isAppearanceMode,
  persistAppearance,
  readAppearancePreference,
} from "./appearance";

describe("appearance preferences", () => {
  it("defaults first-time visitors to system", () => {
    const storage = new Map<string, string>();
    const adapter = {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
    } as unknown as Storage;

    expect(readAppearancePreference(adapter)).toBe("system");
  });

  it("persists only supported appearance modes", () => {
    const storage = new Map<string, string>();
    const adapter = {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
    } as unknown as Storage;

    persistAppearance("light", adapter);
    expect(storage.get(APPEARANCE_STORAGE_KEY)).toBe("light");
    expect(readAppearancePreference(adapter)).toBe("light");
    storage.set(APPEARANCE_STORAGE_KEY, "invalid");
    expect(readAppearancePreference(adapter)).toBe("system");
  });

  it("recognizes the three modes and produces readable labels", () => {
    expect(isAppearanceMode("system")).toBe(true);
    expect(isAppearanceMode("light")).toBe(true);
    expect(isAppearanceMode("dark")).toBe(true);
    expect(isAppearanceMode("neon")).toBe(false);
    expect(appearanceLabel("system")).toBe("System");
    expect(appearanceLabel("dark")).toBe("Dark");
  });
});
