/** Gitilla's mark: a lowercase "g" drawn as two commits joined by a branch. */
export default function BrandMark({ size = 20 }: { size?: number }) {
  return <svg className="brand-mark" width={size} height={size} viewBox="0 0 30 30" aria-hidden="true">
    <circle cx="13" cy="11" r="6.5" fill="none" stroke="var(--lane-0)" strokeWidth="2.6" />
    <path d="M19.5 11V20C19.5 24.5 16.5 26.5 12.5 26.5" fill="none" stroke="var(--lane-1)" strokeWidth="2.6" strokeLinecap="round" />
    <circle cx="19.5" cy="11" r="3.2" fill="var(--lane-0)" />
    <circle cx="10" cy="26.5" r="2.8" fill="var(--lane-1)" />
  </svg>;
}
