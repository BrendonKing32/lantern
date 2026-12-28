import { useEffect, useState } from "react";

/**
 * While the writer types, the top bar fades; moving the pointer, clicking or tabbing brings it
 * back. `active` is false where the bar doesn't fade: outside Write, in focus mode and on a phone.
 */
export function useQuietBar(active: boolean): boolean {
  const [typing, setTyping] = useState(false);
  useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || e.key === "Tab" || e.key === "Escape" || e.key === "Shift") return;
      if (e.target instanceof Element && e.target.closest(".cm-editor") && !e.target.closest(".reference")) setTyping(true);
    };
    const wake = (e: PointerEvent) => {
      if (e.type === "pointermove" && e.pointerType !== "mouse") return;
      if (e.type === "pointermove" && e.clientY > 90) return;
      setTyping(false);
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("pointermove", wake);
    window.addEventListener("pointerdown", wake);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("pointermove", wake);
      window.removeEventListener("pointerdown", wake);
      setTyping(false);
    };
  }, [active]);
  return typing && active;
}
