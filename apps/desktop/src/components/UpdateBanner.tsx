import { useEffect, useState } from "react";
import { Button } from "./Button";
import { ipc, toIpcError } from "../services/ipc";
import { useUpdateCheck } from "../services/queries";
import { useInstallUpdate } from "../services/updateInstall";

/** Grace window before unlocking "Not now" if the process has not exited yet after install succeeds. */
const EXIT_GRACE_MS = 5000;

export function UpdateBanner() {
  const updateCheck = useUpdateCheck();
  const installUpdate = useInstallUpdate();
  const [dismissedVersion, setDismissedVersion] = useState<string | null>(null);
  const [dismissedAfterSuccess, setDismissedAfterSuccess] = useState<string | null>(null);
  const [releaseError, setReleaseError] = useState<{ version: string; message: string } | null>(null);
  const [exitElapsed, setExitElapsed] = useState<boolean>(false);

  useEffect(() => {
    if (!installUpdate.isSuccess) return;
    const timer = setTimeout(() => setExitElapsed(true), EXIT_GRACE_MS);
    return () => {
      clearTimeout(timer);
      setExitElapsed(false);
    };
  }, [installUpdate.isSuccess]);

  const data = updateCheck.data;
  const exitTimedOut: boolean = installUpdate.isSuccess && exitElapsed;
  const busy: boolean = installUpdate.isPending || installUpdate.isSuccess;
  const dismissLocked: boolean = installUpdate.isPending || (installUpdate.isSuccess && !exitTimedOut);

  if (!data || !data.hasUpdate) {
    return null;
  }
  const hiddenByDismiss: boolean =
    dismissedAfterSuccess === data.latestVersion ||
    (dismissedVersion === data.latestVersion && !busy);
  if (hiddenByDismiss) {
    return null;
  }

  const canInstall: boolean = data.downloadUrl !== null && data.assetName !== null && data.assetDigest !== null;
  const currentReleaseError: string | null = releaseError?.version === data.latestVersion ? releaseError.message : null;

  const handleInstall = () => {
    if (data.downloadUrl !== null && data.assetName !== null && data.assetDigest !== null) {
      installUpdate.install({
        downloadUrl: data.downloadUrl,
        assetName: data.assetName,
        assetDigest: data.assetDigest,
      });
    }
  };

  const handleDismiss = () => {
    if (installUpdate.isSuccess) {
      setDismissedAfterSuccess(data.latestVersion);
    }
    setDismissedVersion(data.latestVersion);
  };

  return (
    <div role="region" aria-label="Software update" className="rg-notice-anim flex shrink-0 flex-wrap items-center gap-x-4 gap-y-1 pr-3 pb-1.5 pl-5">
      <p className="text-fg-secondary">
        <strong className="font-bold text-fg">RustGit {data.latestVersion}</strong> is ready. You have {data.currentVersion}.
      </p>
      {installUpdate.isError && <p role="alert" className="min-w-0 break-words text-danger">It could not be installed: {installUpdate.error?.message}</p>}
      {currentReleaseError !== null && <p role="alert" className="min-w-0 break-words text-danger">{currentReleaseError}</p>}
      {installUpdate.isSuccess && <p role="status">The installer is ready. RustGit closes now.</p>}
      {exitTimedOut && <p className="min-w-0 text-sm text-fg-muted">Close RustGit manually if it stays open.</p>}
      {!canInstall && data.releaseUrl === null && <p className="min-w-0 text-sm text-fg-muted">No download link is available for this version.</p>}
      <div className="ml-auto flex items-center gap-2">
        {canInstall ? (
          <Button variant="text" onClick={handleInstall} disabled={busy}>
            {installUpdate.isSuccess ? "Closing…" : installUpdate.isPending ? "Getting the installer…" : "Install update"}
          </Button>
        ) : (
          // Offer the release page when this platform needs a manual install.
          data.releaseUrl !== null && (
            <Button
              variant="text"
              disabled={busy}
              onClick={() => {
                setReleaseError(null);
                void ipc
                  .openGithubPage(data.releaseUrl as string)
                  .catch((error: unknown) => setReleaseError({ version: data.latestVersion, message: toIpcError(error).message }));
              }}
            >
              View release
            </Button>
          )
        )}
        <Button variant="text" disabled={dismissLocked} onClick={handleDismiss} className="text-fg-secondary">
          Not now
        </Button>
      </div>
    </div>
  );
}
