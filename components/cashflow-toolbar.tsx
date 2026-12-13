"use client";

import { ResetFiltersButton } from "@/components/reset-filters-button";
import { TimeSlicer } from "@/components/time-slicer";
import type { TimePresetId } from "@/lib/time-range-presets";

export function CashflowToolbar({
  activePreset,
  onTimePreset,
  onReset,
  filtersDirty = false,
}: {
  activePreset: TimePresetId | null;
  onTimePreset: (preset: TimePresetId) => void;
  onReset: () => void;
  filtersDirty?: boolean;
}) {
  return (
    <div className="flex items-center gap-1.5">
      <ResetFiltersButton onClick={onReset} disabled={!filtersDirty} />
      <TimeSlicer activePreset={activePreset} onSelect={onTimePreset} />
    </div>
  );
}
