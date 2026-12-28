import type { RefEntry, Remote } from "../../services/types";

/** "origin/feature/x" → remote "origin", branch "feature/x" (remote names may contain "/"; the longest match wins). */
export function splitRemoteRef(shortName: string, remotes: readonly Remote[]): { remote: string; branch: string } | null {
  const match: Remote | undefined = [...remotes]
    .sort((a, b) => b.name.length - a.name.length)
    .find((remote) => shortName.startsWith(`${remote.name}/`));
  if (match === undefined) return null;
  const branch: string = shortName.slice(match.name.length + 1);
  return branch === "" || branch === "HEAD" ? null : { remote: match.name, branch };
}

/** The name that a local branch gets when a remote one is checked out. */
export function localNameFor(remoteShortName: string, remotes: readonly Remote[]): string {
  return splitRemoteRef(remoteShortName, remotes)?.branch ?? remoteShortName.slice(remoteShortName.indexOf("/") + 1);
}

/** Turns what someone types into a name Git accepts: "Fix the login" becomes "Fix-the-login". Empty when nothing is left. */
export function branchNameFrom(text: string): string {
  return (
    text
      .trim()
      .replace(/[\s~^:?*[\\\u0000-\u001f\u007f]+|@\{|\.{2,}/g, "-")
      .replace(/\/{2,}/g, "/")
      .split("/")
      .map((part) => part.replace(/^\.+/, "").replace(/(\.lock|\.)+$/i, ""))
      .filter((part) => part !== "")
      .join("/")
      .replace(/^-+|-+$/g, "")
      .replace(/^@$/, "")
  );
}

/** Remote branches that nobody has here yet, without the pointers called HEAD. */
export function remoteBranches(refs: readonly RefEntry[], remotes: readonly Remote[]): RefEntry[] {
  const local: ReadonlySet<string> = new Set(refs.filter((ref) => ref.kind === "local").map((ref) => ref.shortName));
  return refs.filter((ref) => ref.kind === "remote" && !ref.shortName.endsWith("/HEAD") && !local.has(localNameFor(ref.shortName, remotes)));
}
