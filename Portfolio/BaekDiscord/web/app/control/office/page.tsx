import type { Metadata } from "next";
import { ClientOnly } from "@/components/client-only";
import { OfficeView } from "@/components/office/office-view";

export const metadata: Metadata = { title: "AI 사무실 · DevHub" };

/** Under /control so it opens through the phone tunnel like the control page. */
export default function OfficePage() {
  return (
    <ClientOnly fallback={<div className="p-10 text-center text-sm text-muted">AI 사무실을 불러오는 중…</div>}>
      <OfficeView />
    </ClientOnly>
  );
}
