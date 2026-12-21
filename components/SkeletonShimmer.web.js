import React, { useEffect } from "react";

// One CSS animation for the app. No JavaScript frame updates during data fetches.
export default function SkeletonShimmer({ dark }) {
  useEffect(() => {
    if (
      typeof document === "undefined" ||
      document.getElementById("cure-shimmer-style")
    )
      return;
    const style = document.createElement("style");
    style.id = "cure-shimmer-style";
    style.textContent = `
      @keyframes cure-shimmer { from {transform:translateX(-100%)} to {transform:translateX(100%)} }
      .cure-shimmer {position:absolute; inset:0; animation:cure-shimmer 1.45s linear infinite}
      @media (prefers-reduced-motion:reduce) { .cure-shimmer {animation:none;display:none} }
    `;
    document.head.appendChild(style);
  }, []);
  return (
    <div
      aria-hidden="true"
      className="cure-shimmer"
      style={{
        background: `linear-gradient(105deg, transparent 5%, rgba(255,255,255,${dark ? 0.16 : 0.65}) 50%, transparent 95%)`,
      }}
    />
  );
}
