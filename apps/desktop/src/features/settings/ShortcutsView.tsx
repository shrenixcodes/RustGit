import { useState } from "react";
import { Search } from "lucide-react";
import { SHORTCUT_GROUPS, type ShortcutEntry, type ShortcutGroup } from "../../app/shortcutReference";
import { formatShortcut } from "../../app/shortcuts";
import { EmptyState } from "../../components/EmptyState";
import { Input } from "../../components/Input";
import { Kbd } from "../../components/Kbd";
import { Page, Section } from "../../components/Page";
import { matchesSearchTerms } from "../search";

/** The groups with only what matches: words of the action, or keys as they are written here ("ctrl+k"). */
export function filterShortcuts(groups: readonly ShortcutGroup[], query: string): ShortcutGroup[] {
  const matches = ({ action, keys }: ShortcutEntry): boolean => matchesSearchTerms(query, action, ...keys.map((key) => formatShortcut(key)));
  return groups.map((group) => ({ ...group, entries: group.entries.filter(matches) })).filter((group) => group.entries.length > 0);
}

/** Every keyboard shortcut, by where it works. */
export function ShortcutsView() {
  const [query, setQuery] = useState<string>("");
  const groups: ShortcutGroup[] = filterShortcuts(SHORTCUT_GROUPS, query);
  return (
    <Page title="Keyboard shortcuts">
      <Input
        type="search"
        aria-label="Find a shortcut"
        placeholder="What it does, or its keys"
        icon={<Search aria-hidden className="size-4" />}
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        className="max-w-[340px]"
      />
      {groups.length === 0 && (
        <EmptyState
          title="No shortcuts found"
          description={<span role="status">No shortcut matches “{query.trim()}”.</span>}
          className="px-0"
        />
      )}
      <div className="gap-x-12 min-[960px]:columns-2">
        {groups.map((group) => (
          <div key={group.title} className="mb-8 break-inside-avoid-column">
            <Section title={group.title}>
              <dl className="mt-1">
                {group.entries.map(({ action, keys }) => (
                  <div key={action} className="flex min-h-8 items-center gap-4 border-t border-divider first:border-t-0">
                    <dt className="min-w-0 flex-1 py-1">{action}</dt>
                    <dd className="flex shrink-0 items-center gap-1">
                      {keys.map((key) => (
                        <Kbd key={key} shortcut={key} />
                      ))}
                    </dd>
                  </div>
                ))}
              </dl>
            </Section>
          </div>
        ))}
      </div>
    </Page>
  );
}
