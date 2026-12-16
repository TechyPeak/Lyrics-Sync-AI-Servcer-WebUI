import React from "react";

interface SegmentedMeterProps {
  label: string;
  percent: number | null | undefined;
  primaryValue: string;
  meta: string;
  segments?: number;
  accent?: "auto" | "blue" | "green";
}

export function SegmentedMeter({
  label,
  percent,
  primaryValue,
  meta,
  segments = 24,
  accent = "auto",
}: SegmentedMeterProps) {
  const known = typeof percent === "number" && Number.isFinite(percent);
  const clamped = known ? Math.max(0, Math.min(100, percent)) : 0;
  const filledCount = known ? Math.round((clamped / 100) * segments) : 0;

  const segColor = (idx: number) => {
    if (!known || idx >= filledCount) return "seg-empty";
    if (accent === "blue") {
      if (clamped >= 90) return "seg-red";
      if (clamped >= 75) return "seg-yellow";
      return "seg-blue";
    }
    const ratio = (idx + 1) / segments;
    if (ratio >= 0.88) return "seg-red";
    if (ratio >= 0.68) return "seg-yellow";
    return "seg-green";
  };

  return (
    <div className="meter-row">
      <div className="meter-top">
        <span className="meter-label">{label}</span>
        <span className="meter-value">{primaryValue}</span>
      </div>
      <div
        className="meter-bar"
        role="progressbar"
        aria-label={label}
        aria-valuenow={known ? Math.round(clamped) : undefined}
        aria-valuemin={0}
        aria-valuemax={100}
      >
        {Array.from({ length: segments }, (_, idx) => (
          <span key={idx} className={`meter-seg ${segColor(idx)}`} />
        ))}
      </div>
      <div className="meter-meta">{meta}</div>
    </div>
  );
}
