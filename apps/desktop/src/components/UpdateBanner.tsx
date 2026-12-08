import { useState } from "react";
import { Button } from "./Button";
import { ipc, toIpcError } from "../services/ipc";
import { useUpdateCheck } from "../services/queries";
import { useInstallUpdate } from "../services/updateInstall";

export function UpdateBanner() {
  const updateCheck = useUpdateCheck();
  const installUpdate = useInstallUpdate();
  const [dismissedVersion, setDismissedVersion] = useState<string | null>(null);
  const [releaseError, setReleaseError] = useState<string | null>(null);

  const data = updateCheck.data;
  if (!data || !data.hasUpdate || (dismissedVersion === data.latestVersion && !installUpdate.isPending && !installUpdate.isSuccess)) {
    return null;
  }

  const handleInstall = () => {
    if (data.downloadUrl && data.assetName) {
      installUpdate.install({
        downloadUrl: data.downloadUrl,
        assetName: data.assetName,
        assetDigest: data.assetDigest,
      });
    }
  };

  return (
    <div
      role="region"
      aria-label="Software update notification"
      className="rg-notice-anim flex flex-wrap items-center justify-between gap-3 border-b border-accent/30 bg-accent/10 px-4 py-2 text-sm"
    >
      <div className="flex items-center gap-2">
        <span className="inline-block h-2 w-2 rounded-full bg-accent" />
        <span>
          <strong className="font-semibold text-fg">RustGit {data.latestVersion}</strong> is available (current: {data.currentVersion}).
        </span>
        {installUpdate.isError && (
          <span className="text-danger ml-2">Failed to install: {installUpdate.error?.message}</span>
        )}
        {releaseError !== null && <span role="alert" className="text-danger ml-2">{releaseError}</span>}
        {installUpdate.isSuccess && <span role="status">Installer is ready. RustGit will now close.</span>}
      </div>

      <div className="flex items-center gap-2">
        {data.downloadUrl !== null && data.assetName !== null && data.assetDigest !== null ? (
          <Button variant="primary" onClick={handleInstall} disabled={installUpdate.isPending || installUpdate.isSuccess}>
            {installUpdate.isSuccess ? "Closing…" : installUpdate.isPending ? "Preparing installer…" : "Install update"}
          </Button>
        ) : (
          // Offer the release page when this platform needs a manual install.
          data.releaseUrl !== null && (
            <Button variant="primary" disabled={installUpdate.isPending || installUpdate.isSuccess} onClick={() => {
              setReleaseError(null);
              void ipc.openGithubPage(data.releaseUrl as string).catch((error: unknown) => setReleaseError(toIpcError(error).message));
            }}>
              View release
            </Button>
          )
        )}
        <button
          type="button"
          disabled={installUpdate.isPending || installUpdate.isSuccess}
          onClick={() => setDismissedVersion(data.latestVersion)}
          className="text-fg-muted hover:text-fg px-2 py-1 text-xs"
          title="Dismiss notification"
          aria-label="Dismiss update notification"
        >
          Dismiss
        </button>
      </div>
    </div>
  );
}
