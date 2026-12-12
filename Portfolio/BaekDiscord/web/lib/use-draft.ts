"use client";

import { useCallback, useEffect, useRef, useState } from "react";

/**
 * A text field's value that survives leaving the screen: a tap on a notification, a tab switch, a
 * reload, a closed app. Flow's users lost half-written posts that way; here what was typed is kept in
 * this browser (localStorage) per key until it is sent or cleared, and comes back when the field does.
 *
 * Kept only on this device; cleared after 7 days.
 */
const PREFIX = "devhub:draft:";
const MAX_AGE = 7 * 24 * 60 * 60_000;

function read(key: string): string {
  try {
    const raw = localStorage.getItem(PREFIX + key);
    if (!raw) return "";
    const { v, at } = JSON.parse(raw) as { v: string; at: number };
    if (Date.now() - at > MAX_AGE) {
      localStorage.removeItem(PREFIX + key);
      return "";
    }
    return typeof v === "string" ? v : "";
  } catch {
    return "";
  }
}

export function useDraft(key: string, initial = ""): [string, (v: string) => void, () => void, boolean] {
  const [value, setValue] = useState(initial);
  const [restored, setRestored] = useState(false);
  const keyRef = useRef(key);
  // Read after mount (localStorage is not there during server rendering).
  useEffect(() => {
    keyRef.current = key;
    const saved = read(key);
    if (saved) {
      // Reading this browser's storage when the field (key) appears is syncing with an outside store.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setValue(saved);
      setRestored(true);
    } else {
      setValue(initial);
      setRestored(false);
    }
    // initial only matters for a key with no draft
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  const set = useCallback((v: string) => {
    setValue(v);
    try {
      if (v.trim()) localStorage.setItem(PREFIX + keyRef.current, JSON.stringify({ v, at: Date.now() }));
      else localStorage.removeItem(PREFIX + keyRef.current);
    } catch {
      /* storage full or blocked: the field still works */
    }
  }, []);
  const clear = useCallback(() => {
    setValue("");
    setRestored(false);
    try {
      localStorage.removeItem(PREFIX + keyRef.current);
    } catch {
      /* ignore */
    }
  }, []);
  return [value, set, clear, restored];
}
