import { useRef, useState } from "react";

export interface RenameFieldProps {
  /** The name the field starts with, selected. */
  value: string;
  /** The field's accessible name ("Rename Alpha"). */
  label: string;
  /** Called once: with the text on Return or blur, with null on Escape. A key leaves the focus for the caller to place. */
  onDone: (name: string | null, isByKey: boolean) => void;
  className?: string;
}

/** The text field a name turns into while it is renamed: Return saves, Escape cancels. */
export function RenameField({ value, label, onDone, className }: RenameFieldProps) {
  const [name, setName] = useState(value);
  // Enter, Escape and the blur that follows them finish once.
  const isDoneRef = useRef(false);
  const finish = (result: string | null, isByKey: boolean) => {
    if (isDoneRef.current) return;
    isDoneRef.current = true;
    onDone(result, isByKey);
  };
  return (
    <input
      autoFocus
      onFocus={(e) => e.target.select()}
      value={name}
      onChange={(e) => setName(e.target.value)}
      onKeyDown={(e) => {
        // The Return that accepts an input method's suggestion is not a save; WebKit marks it only by its code.
        if (e.nativeEvent.isComposing || e.keyCode === 229) return;
        if (e.key !== "Enter" && e.key !== "Escape") return;
        // The caller moves the focus during this keydown, and WebKit would then press Return on what gets it.
        e.preventDefault();
        finish(e.key === "Enter" ? name : null, true);
      }}
      onBlur={() => finish(name, false)}
      aria-label={label}
      className={[
        // 26px, radius 6, a 1px fg edge on the bg fill, as the canvas draws a name being edited.
        "h-6.5 min-w-0 flex-1 rounded-md border border-fg bg-ground px-2 text-ui text-fg focus-ring",
        className,
      ]
        .filter(Boolean)
        .join(" ")}
    />
  );
}
