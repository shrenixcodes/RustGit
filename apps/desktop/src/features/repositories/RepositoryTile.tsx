const COLOURS = ["strong", "pull", "push", "good", "now", "bad"] as const;

/** A piece of the display with the first letter of a repository, in a colour of its own: it is found again by it before its name is read. */
export function RepositoryTile({ name, path }: { name: string; path: string }) {
  let hash = 0;
  for (const letter of path.replaceAll("\\", "/").toLowerCase()) hash = (hash * 31 + (letter.codePointAt(0) as number)) >>> 0;
  const initial: string = /[\p{L}\p{N}]/u.exec(name)?.[0] ?? name.slice(0, 1);
  return (
    <span aria-hidden style={{ color: `var(--rg-screen-${COLOURS[hash % COLOURS.length]})` }} className="rg-pixel flex size-8 shrink-0 items-center justify-center rounded-lg bg-screen">
      {initial}
    </span>
  );
}
