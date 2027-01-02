import { useId, useState } from "react";

export default function GraphAvatar({ author, url }: { author: string; url?: string | null }) {
  const clip = `avatar-${useId().replace(/:/g, "")}`;
  const [failed, setFailed] = useState<string | null>(null);
  const initials =
    author
      .trim()
      .split(/\s+/)
      .slice(0, 2)
      .map((part) => Array.from(part)[0] ?? "")
      .join("")
      .toUpperCase() || "?";
  return (
    <>
      <defs>
        <clipPath id={clip}>
          <circle r="10" />
        </clipPath>
      </defs>
      <circle r="11" fill="var(--raised)" stroke="currentColor" strokeWidth="2" />
      <text
        textAnchor="middle"
        dominantBaseline="central"
        fill="var(--text)"
        fontSize="8"
        fontWeight="600"
      >
        {initials}
      </text>
      {url && failed !== url && (
        <image
          href={url}
          x="-10"
          y="-10"
          width="20"
          height="20"
          preserveAspectRatio="xMidYMid slice"
          clipPath={`url(#${clip})`}
          crossOrigin="anonymous"
          onError={() => setFailed(url)}
        />
      )}
    </>
  );
}
