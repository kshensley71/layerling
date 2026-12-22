"use client";

import { useEffect, useState } from "react";
import { getDesktopBridge } from "@/lib/desktopBridge";

export const SLICER_CATALOG = [
  { id: "anycubic-slicer-next", name: "Anycubic Slicer Next" },
  { id: "snapmaker-orca", name: "Snapmaker Orca" },
  { id: "orcaslicer", name: "OrcaSlicer" },
] as const;

export type SlicerId = (typeof SLICER_CATALOG)[number]["id"];

export interface SlicerCatalogEntry {
  readonly id: SlicerId;
  readonly name: string;
}

export interface SlicerEntrySetting {
  enabled: boolean;
  customPath: string;
}

export type SlicerSettings = Record<SlicerId, SlicerEntrySetting>;

export const SLICER_SETTINGS_STORAGE_KEY = "layerling.slicers";
export const SLICER_SETTINGS_EVENT = "layerling:slicers-changed";

export function defaultSlicerSettings(): SlicerSettings {
  return {
    "anycubic-slicer-next": { enabled: true, customPath: "" },
    "snapmaker-orca": { enabled: true, customPath: "" },
    orcaslicer: { enabled: true, customPath: "" },
  };
}

export function isSlicerId(value: unknown): value is SlicerId {
  return SLICER_CATALOG.some((entry) => entry.id === value);
}

export function slicerById(id: string): SlicerCatalogEntry | undefined {
  return SLICER_CATALOG.find((entry) => entry.id === id);
}

export function normalizeSlicerSettings(raw: unknown): SlicerSettings {
  const defaults = defaultSlicerSettings();
  if (!raw || typeof raw !== "object") return defaults;
  const record = raw as Record<string, unknown>;
  const result = { ...defaults };
  for (const { id } of SLICER_CATALOG) {
    const item = record[id];
    if (item && typeof item === "object") {
      const entry = item as Record<string, unknown>;
      result[id] = {
        enabled: typeof entry.enabled === "boolean" ? entry.enabled : defaults[id].enabled,
        customPath: typeof entry.customPath === "string" ? entry.customPath.trim() : "",
      };
    }
  }
  return result;
}

export function readSlicerSettings(): SlicerSettings {
  if (typeof window === "undefined") return defaultSlicerSettings();
  try {
    const raw = window.localStorage.getItem(SLICER_SETTINGS_STORAGE_KEY);
    return raw ? normalizeSlicerSettings(JSON.parse(raw)) : defaultSlicerSettings();
  } catch {
    return defaultSlicerSettings();
  }
}

export function enabledSlicersOf(settings: SlicerSettings): Array<SlicerCatalogEntry & { customPath: string }> {
  return SLICER_CATALOG
    .filter((entry) => settings[entry.id].enabled)
    .map((entry) => ({ ...entry, customPath: settings[entry.id].customPath }));
}

export function customSlicerPathsOf(settings: SlicerSettings): Record<string, string> {
  const paths: Record<string, string> = {};
  for (const { id } of SLICER_CATALOG) {
    if (settings[id].customPath) paths[id] = settings[id].customPath;
  }
  return paths;
}

export function syncDesktopSlicerMenu(settings: SlicerSettings): void {
  const bridge = getDesktopBridge();
  if (!bridge?.syncSlicerMenu) return;
  void bridge.syncSlicerMenu(enabledSlicersOf(settings).map((entry) => entry.id)).catch(() => undefined);
}

export function writeSlicerSettings(next: SlicerSettings): SlicerSettings {
  const normalized = normalizeSlicerSettings(next);
  if (typeof window !== "undefined") {
    try {
      window.localStorage.setItem(SLICER_SETTINGS_STORAGE_KEY, JSON.stringify(normalized));
    } catch {
      // Ignore storage quota / blocked storage errors
    }
    window.dispatchEvent(new Event(SLICER_SETTINGS_EVENT));
  }
  syncDesktopSlicerMenu(normalized);
  return normalized;
}

export function useSlicerSettings(): SlicerSettings {
  const [settings, setSettings] = useState<SlicerSettings>(readSlicerSettings);
  useEffect(() => {
    const current = readSlicerSettings();
    setSettings(current);
    syncDesktopSlicerMenu(current);
    const refresh = () => setSettings(readSlicerSettings());
    const onStorage = (event: StorageEvent) => {
      if (event.key === null || event.key === SLICER_SETTINGS_STORAGE_KEY) refresh();
    };
    window.addEventListener(SLICER_SETTINGS_EVENT, refresh);
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener(SLICER_SETTINGS_EVENT, refresh);
      window.removeEventListener("storage", onStorage);
    };
  }, []);
  return settings;
}
