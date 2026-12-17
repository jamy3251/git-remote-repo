import type { Metadata } from "next";
import { ClientOnly } from "@/components/client-only";
import { TogetherView } from "./together-view";

export const metadata: Metadata = { title: "우리 방 · DevHub", robots: { index: false } };

export default function TogetherPage() {
  return (
    <ClientOnly fallback={<div className="p-10 text-center text-sm text-muted">방에 들어가는 중…</div>}>
      <TogetherView />
    </ClientOnly>
  );
}
