"use client";

import { useState } from "react";

export function CopyPrompt({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="prompt-box">
      <button
        type="button"
        className="btn"
        onClick={async () => {
          await navigator.clipboard.writeText(text);
          setCopied(true);
          setTimeout(() => setCopied(false), 2500);
        }}
      >
        {copied ? "Copied — now paste it" : "Copy the instructions"}
      </button>
      <details>
        <summary>Show what will be copied</summary>
        <pre className="prompt">{text}</pre>
      </details>
    </div>
  );
}
