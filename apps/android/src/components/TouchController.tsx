import { useCallback, useEffect, useRef, useState } from "react";

export interface VirtualKeyDef {
  id: string;
  label: string;
  ariaLabel: string;
  key: string;
  code: string;
  keyCode: number;
}

const DPAD_KEYS: Record<"up" | "down" | "left" | "right", VirtualKeyDef> = {
  up: { id: "up", label: "▲", ariaLabel: "Move Up", key: "ArrowUp", code: "ArrowUp", keyCode: 38 },
  down: { id: "down", label: "▼", ariaLabel: "Move Down", key: "ArrowDown", code: "ArrowDown", keyCode: 40 },
  left: { id: "left", label: "◀", ariaLabel: "Move Left", key: "ArrowLeft", code: "ArrowLeft", keyCode: 37 },
  right: { id: "right", label: "▶", ariaLabel: "Move Right", key: "ArrowRight", code: "ArrowRight", keyCode: 39 },
};

const ACTION_KEYS: VirtualKeyDef[] = [
  { id: "jump", label: "JUMP", ariaLabel: "Jump (Enter)", key: "Enter", code: "Enter", keyCode: 13 },
  { id: "fire", label: "FIRE", ariaLabel: "Fire (Space)", key: " ", code: "Space", keyCode: 32 },
];

export function dispatchVirtualKey(
  type: "keydown" | "keyup",
  def: Pick<VirtualKeyDef, "key" | "code" | "keyCode">,
  target?: EventTarget | null,
): void {
  const event = new KeyboardEvent(type, {
    key: def.key,
    code: def.code,
    bubbles: true,
    cancelable: true,
  });
  Object.defineProperty(event, "keyCode", { value: def.keyCode });
  Object.defineProperty(event, "which", { value: def.keyCode });

  window.dispatchEvent(event);
  if (target && target !== window) {
    try {
      target.dispatchEvent(
        new KeyboardEvent(type, {
          key: def.key,
          code: def.code,
          bubbles: true,
          cancelable: true,
        }),
      );
    } catch {
      // Cross-origin iframes ignore synthetic dispatch; window listener still handles same-origin & Ruffle hooks.
    }
  }
}

export function TouchController({
  targetRef,
}: {
  targetRef?: { current: HTMLElement | null };
}) {
  const [pressed, setPressed] = useState<Record<string, boolean>>({});
  const activeDefs = useRef<Map<string, VirtualKeyDef>>(new Map());

  const press = useCallback(
    (def: VirtualKeyDef) => {
      if (activeDefs.current.has(def.id)) return;
      activeDefs.current.set(def.id, def);
      setPressed((prev) => ({ ...prev, [def.id]: true }));
      dispatchVirtualKey("keydown", def, targetRef?.current);
    },
    [targetRef],
  );

  const release = useCallback(
    (def: VirtualKeyDef) => {
      if (!activeDefs.current.has(def.id)) return;
      activeDefs.current.delete(def.id);
      setPressed((prev) => {
        const next = { ...prev };
        delete next[def.id];
        return next;
      });
      dispatchVirtualKey("keyup", def, targetRef?.current);
    },
    [targetRef],
  );

  useEffect(() => {
    return () => {
      for (const def of activeDefs.current.values()) {
        dispatchVirtualKey("keyup", def, targetRef?.current);
      }
      activeDefs.current.clear();
    };
  }, [targetRef]);

  const bindKeyButton = (def: VirtualKeyDef, className: string) => (
    <button
      key={def.id}
      type="button"
      className={`${className}${pressed[def.id] ? " active" : ""}`}
      aria-label={def.ariaLabel}
      aria-pressed={Boolean(pressed[def.id])}
      data-virtual-key={def.code}
      onPointerDown={(e) => {
        e.preventDefault();
        press(def);
      }}
      onPointerUp={() => release(def)}
      onPointerCancel={() => release(def)}
      onPointerLeave={() => release(def)}
      onContextMenu={(e) => e.preventDefault()}
    >
      {def.label}
    </button>
  );

  return (
    <div className="touch-controller" role="group" aria-label="Touch game controls">
      <div className="dpad" aria-label="Directional pad">
        <div className="dpad-empty" />
        {bindKeyButton(DPAD_KEYS.up, "touch-btn dpad-btn")}
        <div className="dpad-empty" />
        {bindKeyButton(DPAD_KEYS.left, "touch-btn dpad-btn")}
        <div className="dpad-center" aria-hidden="true" />
        {bindKeyButton(DPAD_KEYS.right, "touch-btn dpad-btn")}
        <div className="dpad-empty" />
        {bindKeyButton(DPAD_KEYS.down, "touch-btn dpad-btn")}
        <div className="dpad-empty" />
      </div>

      <div className="action-pad" aria-label="Action buttons">
        {ACTION_KEYS.map((def) =>
          bindKeyButton(def, `touch-btn action-btn action-${def.id}`),
        )}
      </div>
    </div>
  );
}
