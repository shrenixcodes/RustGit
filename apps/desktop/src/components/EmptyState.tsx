import type { ReactNode } from "react";

interface EmptyStateProps {
  title: string;
  description: ReactNode;
  action?: ReactNode;
  className?: string;
}

/** Says what would be here and how it gets here, below a line that leads to an empty place. */
export function EmptyState({ title, description, action, className = "" }: EmptyStateProps) {
  return (
    <div className={`flex flex-col items-start px-8 py-10 ${className}`}>
      <svg aria-hidden width="146" height="16" fill="none" className="mb-5">
        <path d="M0 8H48" stroke="var(--rg-lane-0)" strokeWidth="4.5" />
        <circle cx="48" cy="8" r="4.8" stroke="var(--rg-lane-0)" strokeWidth="4.4" fill="var(--rg-surface)" />
        <path d="M59 8H130" stroke="var(--rg-next)" strokeWidth="4" strokeDasharray="4 4" />
        <circle cx="137" cy="8" r="6.5" stroke="var(--rg-next)" strokeWidth="3" />
      </svg>
      <h3 className="rg-title text-fg">{title}</h3>
      <p className="mt-1.5 max-w-[60ch] text-fg-secondary">{description}</p>
      {action && <div className="mt-5 flex items-center gap-2">{action}</div>}
    </div>
  );
}
