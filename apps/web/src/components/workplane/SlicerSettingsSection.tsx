"use client";

import { useCallback, useEffect, useState } from "react";
import { getDesktopBridge, type DesktopSlicerDetection } from "@/lib/desktopBridge";
import { t } from "@/lib/i18n";
import {
  SLICER_CATALOG,
  customSlicerPathsOf,
  useSlicerSettings,
  writeSlicerSettings,
  type SlicerId,
} from "@/lib/slicerSettings";

/**
 * Slicer configuration under Settings -> Output: lets users choose which slicers
 * appear in the File -> Send to slicer menu and optionally configure a custom
 * executable or AppImage path for each slicer.
 */
export function SlicerSettingsSection() {
  const settings = useSlicerSettings();
  const desktop = getDesktopBridge();
  const [detections, setDetections] = useState<Record<string, DesktopSlicerDetection>>({});

  const refreshDetections = useCallback(() => {
    const bridge = getDesktopBridge();
    if (!bridge?.detectSlicers) return;
    void bridge.detectSlicers(customSlicerPathsOf(settings))
      .then((list) => {
        const next: Record<string, DesktopSlicerDetection> = {};
        for (const item of list) next[item.id] = item;
        setDetections(next);
      })
      .catch(() => undefined);
  }, [settings]);

  useEffect(() => {
    refreshDetections();
  }, [refreshDetections]);

  const updateSlicer = (id: SlicerId, patch: Partial<{ enabled: boolean; customPath: string }>) => {
    writeSlicerSettings({
      ...settings,
      [id]: {
        ...settings[id],
        ...patch,
      },
    });
  };

  const browseSlicer = async (id: SlicerId) => {
    const bridge = getDesktopBridge();
    if (!bridge?.browseSlicerExecutable) return;
    const chosen = await bridge.browseSlicerExecutable({
      slicerId: id,
      currentPath: settings[id].customPath,
    }).catch(() => null);
    if (chosen) {
      updateSlicer(id, { customPath: chosen, enabled: true });
    }
  };

  return (
    <div className="workspace-slicer-settings">
      <div className="workspace-section-heading">
        <strong>{t("slicers.settingsTitle")}</strong>
        <span>{t("slicers.settingsHint")}</span>
      </div>

      <div className="workspace-slicer-list">
        {SLICER_CATALOG.map((slicer) => {
          const entry = settings[slicer.id];
          const detected = detections[slicer.id];
          const statusText = !desktop
            ? null
            : detected?.found
              ? t(detected.source === "custom" ? "slicers.statusCustom" : "slicers.statusDetected", { path: detected.displayPath })
              : t("slicers.statusMissing");

          return (
            <div className="workspace-backup-folder workspace-slicer-card" key={slicer.id}>
              <label className="workspace-slicer-toggle">
                <input
                  type="checkbox"
                  checked={entry.enabled}
                  onChange={(event) => updateSlicer(slicer.id, { enabled: event.currentTarget.checked })}
                />
                <strong>{slicer.name}</strong>
                <span className="workspace-slicer-toggle-note">{t("slicers.showInMenu")}</span>
              </label>

              {desktop ? (
                <>
                  <div className="workspace-slicer-path-row">
                    <input
                      type="text"
                      className="workspace-slicer-path-input"
                      value={entry.customPath}
                      placeholder={t("slicers.pathPlaceholder")}
                      aria-label={`${slicer.name} executable path`}
                      onChange={(event) => updateSlicer(slicer.id, { customPath: event.currentTarget.value })}
                    />
                    <span className="workspace-backup-buttons">
                      <button type="button" onClick={() => void browseSlicer(slicer.id)}>
                        {t("slicers.browse")}
                      </button>
                      {entry.customPath ? (
                        <button type="button" onClick={() => updateSlicer(slicer.id, { customPath: "" })}>
                          {t("slicers.clear")}
                        </button>
                      ) : null}
                    </span>
                  </div>
                  {statusText ? (
                    <p className={`workspace-backup-hint workspace-slicer-status${detected?.found ? " is-found" : ""}`}>
                      {statusText}
                    </p>
                  ) : null}
                </>
              ) : null}
            </div>
          );
        })}
      </div>

      {desktop ? (
        <div className="workspace-backup-buttons">
          <button type="button" onClick={refreshDetections}>
            {t("slicers.rescan")}
          </button>
        </div>
      ) : (
        <p className="workspace-backup-hint">{t("slicers.desktopOnlyHint")}</p>
      )}
    </div>
  );
}
