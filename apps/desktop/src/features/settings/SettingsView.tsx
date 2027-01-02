import { useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { formatShortcut } from "../../app/shortcuts";
import { Button } from "../../components/Button";
import { Checkbox } from "../../components/Checkbox";
import { CopyButton } from "../../components/CopyButton";
import { ErrorNotice } from "../../components/ErrorNotice";
import { Page, Section } from "../../components/Page";
import { SegmentedControl, type SegmentOption } from "../../components/SegmentedControl";
import { ipc, toIpcError, type IpcError } from "../../services/ipc";
import { useGitInfo, useSetTheme, useSettings, useUpdateCheck } from "../../services/queries";
import { useInstallUpdate } from "../../services/updateInstall";
import { appVersion } from "../../services/window";
import type { ThemePreference, UpdateCheckResult } from "../../services/types";
import { SCALES, usePreferences, type GraphStyle, type MotionPreference, type Personality, type PullPreference } from "../../stores/preferences";
import { GithubAccount } from "./GithubAccount";

const THEMES: readonly SegmentOption<ThemePreference>[] = [
  { value: "system", label: "System" },
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
];
const SIZES: readonly SegmentOption<string>[] = SCALES.map((scale) => ({ value: String(scale), label: `${Math.round(scale * 100)} %` }));
const WORKSPACES: readonly SegmentOption<Personality>[] = [
  { value: "quiet", label: "Quiet" },
  { value: "deep", label: "Deep" },
];
const GRAPHS: readonly SegmentOption<GraphStyle>[] = [
  { value: "atlas", label: "Pixel atlas" },
  { value: "lines", label: "Lines" },
];
const SYSTEM: string = /Win/i.test(navigator.userAgent) ? "Windows" : /Mac/i.test(navigator.userAgent) ? "macOS" : "the system";
const MOTIONS: readonly SegmentOption<MotionPreference>[] = [
  { value: "full", label: "Full" },
  { value: "system", label: `Follow ${SYSTEM}` },
  { value: "reduce", label: "Reduced" },
];
const PULLS: readonly SegmentOption<PullPreference>[] = [
  { value: "ff_only", label: "Ask" },
  { value: "merge", label: "Merge" },
  { value: "rebase", label: "Rebase" },
];

/** Keys inside a sentence. They do not break apart at the end of a line. */
const Keys = ({ of }: { of: string }) => <span className="whitespace-nowrap">{formatShortcut(of)}</span>;

export function SettingsView() {
  const settings = useSettings();
  const setTheme = useSetTheme();
  const git = useGitInfo();
  const { personality, setPersonality, graph, setGraph, motion, setMotion, scale, setScale, autoFetch, setAutoFetch, pullMode, setPullMode } = usePreferences();

  return (
    <Page title="Settings">
      <Section title="Appearance">
        {settings.isError && <ErrorNotice title="Could not read the settings" error={settings.error} />}
        {setTheme.isError && <ErrorNotice title="Could not save the theme" error={setTheme.error} />}
        <Setting label="Theme" note={`System is light or dark together with ${SYSTEM}.`}>
          <SegmentedControl label="Theme" options={THEMES} value={settings.data?.theme} onChange={(theme) => setTheme.mutate(theme)} disabled={settings.data === undefined || setTheme.isPending} />
        </Setting>
        <Setting label="Size" note={<>Text and everything around it. <Keys of="Mod++" /> and <Keys of="Mod+-" /> change it anywhere, <Keys of="Mod+0" /> goes back.</>}>
          <SegmentedControl label="Size" options={SIZES} value={String(scale)} onChange={(value) => setScale(Number(value))} />
        </Setting>
        <Setting label="Workspace" note={<>Quiet has more room, for everyday work. Deep is denser and darker, for reading a lot of history. <Keys of="Mod+Shift+D" /> switches.</>}>
          <SegmentedControl label="Workspace" options={WORKSPACES} value={personality} onChange={setPersonality} />
        </Setting>
        <Setting label="History" note="Pixel atlas puts a landscape behind the branches, from the sea to the stars. Lines shows only the branches.">
          <SegmentedControl label="History" options={GRAPHS} value={graph} onChange={setGraph} />
        </Setting>
        <Setting label="Motion" note="Reduced shows every change at once, without movement.">
          <SegmentedControl label="Motion" options={MOTIONS} value={motion} onChange={setMotion} />
        </Setting>
      </Section>

      <Section title="GitHub" note="For cloning your repositories and publishing new ones. GitHub is not needed for anything else.">
        <GithubAccount />
      </Section>

      <Section title="Git">
        <Setting label="Fetch automatically" note="Looks for new commits every 5 minutes while RustGit is on the screen. It never asks for a password; a failure is only noted in the activity list.">
          <Checkbox checked={autoFetch} onChange={setAutoFetch}>
            <span className="sr-only">Fetch automatically</span>
          </Checkbox>
        </Setting>
        <Setting label="Pull when both sides have new commits" note="Merge joins them with a commit. Rebase puts your commits on top of the others.">
          <SegmentedControl label="Pull when both sides have new commits" options={PULLS} value={pullMode} onChange={setPullMode} />
        </Setting>
        {git.isError ? (
          <ErrorNotice title="Git is not available" error={git.error} />
        ) : (
          <Setting
            label={git.data === undefined ? "Git" : `Git ${git.data.version}`}
            note={
              git.data === undefined ? (
                <span className="rg-late">Looking for Git…</span>
              ) : (
                <span className="flex items-center gap-1">
                  <span data-selectable title={git.data.executable} className="rg-code min-w-0 truncate">
                    {git.data.executable}
                  </span>
                  <CopyButton value={git.data.executable} label="Copy the path" />
                </span>
              )
            }
          >
            <span className="max-w-[34ch] text-sm text-fg-muted">RustGit uses the Git on your PATH, or a standard installation if there is none.</span>
          </Setting>
        )}
      </Section>

      <Updates />
    </Page>
  );
}

function Updates() {
  const check = useUpdateCheck();
  const version = useQuery({ queryKey: ["app-version"], queryFn: appVersion, staleTime: Infinity, retry: false });
  const { data } = check;
  const current: string | undefined = data?.currentVersion ?? version.data;
  return (
    <Section title="Updates">
      <Setting
        label={`RustGit${current === undefined ? "" : ` ${current}`}`}
        note={
          <span role="status">{check.isFetching ? "Looking for a newer version…" : data === undefined ? "RustGit looks for a newer version when it starts." : data.hasUpdate ? `${data.latestVersion} is available.` : "This is the newest version."}</span>
        }
      >
        <Button disabled={check.isFetching} onClick={() => void check.refetch()}>
          Check for updates
        </Button>
      </Setting>
      {check.isError && <ErrorNotice title="Could not look for updates" error={check.error} />}
      {data?.hasUpdate === true && <NewVersion update={data} />}
    </Section>
  );
}

function NewVersion({ update }: { update: UpdateCheckResult }) {
  const installer = useInstallUpdate();
  const [openFailed, setOpenFailed] = useState<IpcError | null>(null);
  const { latestVersion, releaseNotes, downloadUrl, assetName, assetDigest, releaseUrl } = update;
  const busy: boolean = installer.isPending || installer.isSuccess;
  return (
    <div className="mt-2 rounded-xl bg-fill px-5 py-4">
      <h3 className="rg-heading">New in {latestVersion}</h3>
      {releaseNotes !== null && <p className="mt-1 max-h-48 max-w-[76ch] overflow-y-auto whitespace-pre-wrap text-fg-secondary">{releaseNotes}</p>}
      <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2">
        {downloadUrl !== null && assetName !== null && assetDigest !== null ? (
          <Button variant="primary" disabled={busy} onClick={() => installer.install({ downloadUrl, assetName, assetDigest })}>
            {installer.isSuccess ? "Closing…" : installer.isPending ? "Getting the installer…" : "Install update"}
          </Button>
        ) : (
          releaseUrl !== null && (
            <Button
              variant="primary"
              onClick={() => {
                setOpenFailed(null);
                void ipc.openGithubPage(releaseUrl).catch((cause: unknown) => setOpenFailed(toIpcError(cause)));
              }}
            >
              View release on GitHub
            </Button>
          )
        )}
        {installer.isSuccess && <p role="status">The installer is ready. RustGit closes now.</p>}
      </div>
      {installer.error !== null && (
        <div className="mt-3">
          <ErrorNotice title="Could not install the update" error={installer.error} />
        </div>
      )}
      {openFailed !== null && (
        <div className="mt-3">
          <ErrorNotice title="Could not open the page" error={openFailed} hint={null} />
        </div>
      )}
    </div>
  );
}

/** One setting: what it is and what it changes on the left, the choice on the right. `controls` is the id of a single field. */
function Setting({ label, note, controls, children }: { label: string; note: ReactNode; controls?: string; children: ReactNode }) {
  return (
    <div data-setting className="flex flex-wrap items-center gap-x-8 gap-y-2 border-divider py-3 [[data-setting]+&]:border-t">
      <div className="min-w-64 flex-1">
        {controls === undefined ? (
          <p className="font-semibold">{label}</p>
        ) : (
          <label htmlFor={controls} className="font-semibold">
            {label}
          </label>
        )}
        <div className="max-w-[64ch] text-fg-muted">{note}</div>
      </div>
      {children}
    </div>
  );
}
