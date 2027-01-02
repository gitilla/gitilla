import "./Skeleton.css";

/** Placeholder rows shown while Git data loads, so the layout does not jump. */
export default function Skeleton({
  rows = 6,
  label,
  className = "",
}: {
  rows?: number;
  label: string;
  className?: string;
}) {
  return (
    <div className={`skeleton ${className}`} role="status" aria-label={label}>
      {Array.from({ length: rows }, (_, index) => (
        <span key={index} className="skeleton-row">
          <i style={{ width: `${40 + ((index * 37) % 50)}%` }} />
        </span>
      ))}
    </div>
  );
}
