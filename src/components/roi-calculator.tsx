import * as React from "react";
import { Slider } from "@/components/ui/slider";

export function ROISlider({
  label,
  min,
  max,
  step,
  value,
  onChange,
  unit,
}: {
  label: string;
  min: number;
  max: number;
  step: number;
  value: number;
  onChange: (val: number) => void;
  unit: string;
}) {
  return (
    <div className="space-y-4">
      <div className="flex justify-between items-end">
        <label className="text-sm font-bold uppercase tracking-widest text-muted-foreground">
          {label}
        </label>
        <span className="text-2xl font-black text-foreground">
          {unit === "R$" ? "R$ " : ""}
          {value}
          {unit === "%" ? "%" : ""}
        </span>
      </div>
      <Slider
        aria-label={label}
        min={min}
        max={max}
        step={step}
        value={[value]}
        onValueChange={(vals) => onChange(vals[0])}
        className="cursor-pointer"
      />
    </div>
  );
}
