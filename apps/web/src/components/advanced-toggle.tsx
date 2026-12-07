"use client";

import { useRouter } from "next/navigation";

/**
 * The advanced switch: one tap reveals the raw data behind each feed item (queries, positions,
 * run ids, gate codes) for whoever wants it. Remembered in a cookie, so it survives the
 * session and is read on the server; the whole page does not reload, only re-renders.
 */
export function AdvancedToggle({ initial }: { initial: boolean }) {
  const router = useRouter();
  return (
    <label className="advanced-toggle">
      <input
        type="checkbox"
        defaultChecked={initial}
        onChange={(event) => {
          document.cookie = `wh_advanced=${event.target.checked ? "1" : "0"}; path=/; max-age=31536000; samesite=lax`;
          router.refresh();
        }}
      />
      <span>Advanced</span>
    </label>
  );
}
