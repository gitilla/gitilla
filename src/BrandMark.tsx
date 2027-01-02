/** Gitilla's mark: a "G" with Godzilla's dorsal plates; the bar of the G is a branch ending on a commit. Fixed brand colors, same as the app icon. */
export default function BrandMark({ size = 20 }: { size?: number }) {
  return (
    <svg className="brand-mark" width={size} height={size} viewBox="5.5 5 50 50" aria-hidden="true">
      <g fill="#2ec4b6" stroke="#2ec4b6" strokeWidth="1.5" strokeLinejoin="round">
        <path d="M14.98 28.14L9.05 20.75L18.42 22.19Z" />
        <path d="M20.67 20.01L18.39 8.39L26.74 16.79Z" />
        <path d="M29.81 16.13L33.88 7.07L36.66 16.61Z" />
      </g>
      <path
        d="M45.4 23.53A17 17 0 1 0 48.83 36.37H40.6"
        fill="none"
        stroke="#f5a524"
        strokeWidth="6.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle cx="34" cy="36.37" r="5" fill="none" stroke="#ff6b5b" strokeWidth="3.2" />
    </svg>
  );
}
