"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { showIconBadge, titleWithMark } from "./icon-badge";

const onLook = (cb: () => void) => {
  window.addEventListener("focus", cb);
  window.addEventListener("blur", cb);
  document.addEventListener("visibilitychange", cb);
  return () => {
    window.removeEventListener("focus", cb);
    window.removeEventListener("blur", cb);
    document.removeEventListener("visibilitychange", cb);
  };
};

/** True while the person has this page in front of them. */
export function useLooking(): boolean {
  return useSyncExternalStore(
    onLook,
    () => document.visibilityState === "visible" && document.hasFocus(),
    () => true,
  );
}

/**
 * Keeps the title and every icon in step: `count` waits for the person, `newsAt` is when something last
 * changed. News counts only when it came while the page was not in front, and is gone once it is.
 */
export function useIconBadge({ count, newsAt, title, off = false }: { count: number; newsAt: number; title: string; off?: boolean }): void {
  const looking = useLooking();
  const [seenAt, setSeenAt] = useState(() => Date.now());
  // Looking at the page is seeing everything up to now.
  if (looking && newsAt > seenAt) setSeenAt(newsAt);
  const fresh = !looking && newsAt > seenAt;
  const shown = useRef(false);

  useEffect(() => {
    if (off) return;
    document.title = titleWithMark(title, { count, fresh });
    if (!count && !fresh && !shown.current) return; // nothing to take down yet
    shown.current = true;
    void showIconBadge({ count, fresh });
  }, [count, fresh, title, off]);

  useEffect(() => {
    if (off) return;
    return () => {
      if (shown.current) void showIconBadge({ count: 0, fresh: false });
    };
  }, [off]);
}
