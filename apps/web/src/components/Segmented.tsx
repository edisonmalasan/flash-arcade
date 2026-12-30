import type { CSSProperties } from "react";

// One persistent highlight. CSS can reverse or retarget it while it is moving.
export function Segmented<T extends string>({
  label,
  options,
  value,
  onChange,
  disabled = false,
}: {
  label: string;
  options: readonly T[];
  value: T;
  onChange: (value: T) => void;
  disabled?: boolean;
}) {
  return (
    <div
      className="segments"
      role="group"
      aria-label={label}
      style={{ "--count": options.length, "--position": options.indexOf(value) } as CSSProperties}
    >
      {options.map((option) => (
        <button
          key={option}
          type="button"
          disabled={disabled}
          aria-pressed={value === option}
          onClick={() => onChange(option)}
        >
          {option}
        </button>
      ))}
      {/* The key and its lettering travel in opposite directions. Labels stay fixed and
          switch ink exactly at the edge of the yellow key, even during a reversal. */}
      <span aria-hidden="true" className="segment-key">
        <span>
          {options.map((option) => (
            <span key={option} data-label={option} />
          ))}
        </span>
      </span>
    </div>
  );
}
