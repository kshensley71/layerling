"use client";

import { Check, LoaderCircle, X } from "lucide-react";
import { EdgeModifierSlider } from "@/components/workplane/EdgeModifierPanel";
import { MovableToolPanel } from "@/components/workplane/MovableToolPanel";
import {
  defaultBendDirection,
  estimateBendRadius,
  validBendDirections,
  type BendAnchor,
  type BendAxis,
} from "@/lib/bendObject";
import { t } from "@/lib/i18n";
import { formatLengthMm, lengthDisplayUnit } from "@/lib/measurementUnits";
import { useLanguage } from "@/lib/useLanguage";
import type { WorkplaneWorkspaceSettings } from "@/types/layerling";

export type BendToolSettings = {
  /** Axis along the body that curves ("x" = X, "z" = Y, "y" = Z). */
  axis: BendAxis;
  /** Perpendicular axis the bend curves toward. */
  direction: BendAxis;
  /** Bend angle in degrees (-360 to 360). */
  angle: number;
  /** Which part of the bend stays anchored in place. */
  anchor: BendAnchor;
  /** When true, the entire span along `axis` bends; when false, only `regionStart..regionEnd` % bends. */
  wholeBody: boolean;
  /** Start of the bend region along `axis`, in percent (0..99). */
  regionStart: number;
  /** End of the bend region along `axis`, in percent (1..100). */
  regionEnd: number;
};

const AXES: readonly BendAxis[] = ["x", "z", "y"];
const ANCHORS: readonly BendAnchor[] = ["center", "start", "end"];
const ANGLE_PRESETS: readonly number[] = [-90, 45, 90, 180];

/**
 * Bend tool panel: curves a body along any axis by a chosen angle (-360° to 360°),
 * over the whole object or a selected bend region with straight ends, with a live
 * translucent preview in the 3D viewport before applying.
 */
export function BendPanel({
  targetName,
  bounds,
  settings,
  workspace,
  busy,
  error,
  onChange,
  onApply,
  onCancel,
}: {
  targetName: string;
  bounds: { minX: number; maxX: number; minY: number; maxY: number; minZ: number; maxZ: number } | null;
  settings: BendToolSettings;
  workspace: WorkplaneWorkspaceSettings;
  busy: boolean;
  error: string | null;
  onChange: (patch: Partial<BendToolSettings>) => void;
  onApply: () => void;
  onCancel: () => void;
}) {
  useLanguage();
  const title = t("bend.title");
  const directions = validBendDirections(settings.axis);
  const regionStart = settings.wholeBody ? 0 : Math.max(0, Math.min(99, settings.regionStart)) / 100;
  const regionEnd = settings.wholeBody ? 1 : Math.max(regionStart * 100 + 1, Math.min(100, settings.regionEnd)) / 100;
  const radiusInfo = bounds
    ? estimateBendRadius(bounds, {
      axis: settings.axis,
      direction: settings.direction,
      angle: settings.angle,
      regionStart,
      regionEnd,
    })
    : null;
  const unit = lengthDisplayUnit(workspace).label;
  const zeroAngle = Math.abs(settings.angle) < 1e-4;
  const canApply = !busy && !zeroAngle && (!radiusInfo || !radiusInfo.tooTight);

  const handleAxisChange = (axis: BendAxis) => {
    const valid = validBendDirections(axis);
    const direction = valid.includes(settings.direction) ? settings.direction : defaultBendDirection(axis);
    onChange({ axis, direction });
  };

  return (
    <MovableToolPanel className="edge-modifier-panel shell-panel offset-panel bend-panel" ariaLabel={title}>
      {(handleProps) => (<>
      <div className="edge-modifier-header movable" title={t("panel.moveHint")} {...handleProps}>
        <div>
          <strong>{title}</strong>
          <span>{t("bend.subtitle")}</span>
        </div>
        <div className="panel-header-actions">
          <button type="button" aria-label={t("bend.cancel")} disabled={busy} onClick={onCancel}><X size={20} /></button>
        </div>
      </div>

      <div className="edge-modifier-target">
        <strong>{targetName}</strong>
        <span>{t("bend.help")}</span>
      </div>

      <div className="edge-modifier-field shell-openings" role="radiogroup" aria-label={t("bend.axis")}>
        <span>{t("bend.axis")}</span>
        <div className="shell-opening-options">
          {AXES.map((option) => (
            <button
              key={option}
              type="button"
              role="radio"
              aria-checked={settings.axis === option}
              className={settings.axis === option ? "active" : ""}
              disabled={busy}
              onClick={() => handleAxisChange(option)}
            >
              {t(`bend.axis.${option}`)}
            </button>
          ))}
        </div>
      </div>

      <div className="edge-modifier-field shell-openings" role="radiogroup" aria-label={t("bend.direction")}>
        <span>{t("bend.direction")}</span>
        <div className="shell-opening-options">
          {directions.map((option) => (
            <button
              key={option}
              type="button"
              role="radio"
              aria-checked={settings.direction === option}
              className={settings.direction === option ? "active" : ""}
              disabled={busy}
              onClick={() => onChange({ direction: option })}
            >
              {t(`bend.direction.${option}`)}
            </button>
          ))}
        </div>
      </div>

      <EdgeModifierSlider
        label={t("bend.angle")}
        value={settings.angle}
        min={-360}
        max={360}
        step={1}
        unit="°"
        workspace={workspace}
        disabled={busy}
        onChange={(value) => onChange({ angle: Math.round(value * 10) / 10 })}
      />

      <div className="edge-modifier-field shell-openings" role="group" aria-label={t("bend.anglePresets")}>
        <div className="shell-opening-options">
          {ANGLE_PRESETS.map((preset) => (
            <button
              key={preset}
              type="button"
              className={Math.abs(settings.angle - preset) < 1e-3 ? "active" : ""}
              disabled={busy}
              onClick={() => onChange({ angle: preset })}
            >
              {preset}°
            </button>
          ))}
        </div>
      </div>

      <div className="edge-modifier-field shell-openings" role="radiogroup" aria-label={t("bend.anchor")}>
        <span>{t("bend.anchor")}</span>
        <div className="shell-opening-options">
          {ANCHORS.map((option) => (
            <button
              key={option}
              type="button"
              role="radio"
              aria-checked={settings.anchor === option}
              className={settings.anchor === option ? "active" : ""}
              disabled={busy}
              onClick={() => onChange({ anchor: option })}
            >
              {t(`bend.anchor.${option}`)}
            </button>
          ))}
        </div>
      </div>

      <label className="edge-modifier-field offset-copy">
        <input
          type="checkbox"
          checked={settings.wholeBody}
          disabled={busy}
          onChange={(event) => onChange({ wholeBody: event.target.checked })}
        />
        <span>{t("bend.wholeBody")}</span>
      </label>

      {settings.wholeBody ? null : (
        <>
          <EdgeModifierSlider
            label={t("bend.regionStart")}
            value={settings.regionStart}
            min={0}
            max={Math.max(0, settings.regionEnd - 1)}
            step={1}
            unit="%"
            workspace={workspace}
            disabled={busy}
            onChange={(value) => onChange({ regionStart: Math.max(0, Math.min(settings.regionEnd - 1, Math.round(value))) })}
          />
          <EdgeModifierSlider
            label={t("bend.regionEnd")}
            value={settings.regionEnd}
            min={Math.min(100, settings.regionStart + 1)}
            max={100}
            step={1}
            unit="%"
            workspace={workspace}
            disabled={busy}
            onChange={(value) => onChange({ regionEnd: Math.min(100, Math.max(settings.regionStart + 1, Math.round(value))) })}
          />
        </>
      )}

      {radiusInfo && !radiusInfo.tooTight ? (
        <span className="shell-openings-summary">
          {t("bend.radiusInfo", { radius: `${formatLengthMm(radiusInfo.innerRadius, workspace.accuracy, workspace)} ${unit}` })}
        </span>
      ) : null}

      {radiusInfo?.tooTight ? (
        <div className="edge-modifier-error" role="alert">{t("bend.error.tooTight")}</div>
      ) : error ? (
        <div className="edge-modifier-error" role="alert">{error}</div>
      ) : null}

      <div className="edge-modifier-footer">
        <button type="button" className="secondary" disabled={busy} onClick={onCancel}>{t("common.cancel")}</button>
        <button type="button" className="primary" disabled={!canApply} onClick={onApply}>
          {busy ? <LoaderCircle className="edge-modifier-spinner" size={17} /> : <Check size={17} />}
          {busy ? t("bend.working") : t("bend.apply")}
        </button>
      </div>
      </>)}
    </MovableToolPanel>
  );
}
