/** A folder on this computer. Without enough room its beginning gives way: the end says which one it is. */
export function PathText({ path, className = "" }: { path: string; className?: string }) {
  return (
    <span dir="rtl" title={path} className={`min-w-0 truncate text-left font-mono text-[0.93em] ${className}`}>
      <bdi dir="ltr">{path}</bdi>
    </span>
  );
}
