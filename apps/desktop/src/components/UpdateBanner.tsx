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

  const busy: boolean = installUpdate.isPending || installUpdate.isSuccess;

  return (
    <div role="region" aria-label="Software update" className="rg-notice-anim flex shrink-0 flex-wrap items-center gap-x-4 gap-y-1 pr-3 pb-1.5 pl-5">
      <p className="text-fg-secondary">
        <strong className="font-bold text-fg">RustGit {data.latestVersion}</strong> is ready. You have {data.currentVersion}.
      </p>
      {installUpdate.isError && <p role="alert" className="text-danger">It could not be installed: {installUpdate.error?.message}</p>}
      {releaseError !== null && <p role="alert" className="text-danger">{releaseError}</p>}
      {installUpdate.isSuccess && <p role="status">The installer is ready. RustGit closes now.</p>}
      <div className="ml-auto flex items-center gap-2">
        {data.downloadUrl !== null && data.assetName !== null && data.assetDigest !== null ? (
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
                void ipc.openGithubPage(data.releaseUrl as string).catch((error: unknown) => setReleaseError(toIpcError(error).message));
              }}
            >
              View release
            </Button>
          )
        )}
        <Button variant="text" disabled={busy} onClick={() => setDismissedVersion(data.latestVersion)} className="text-fg-secondary">
          Not now
        </Button>
      </div>
    </div>
  );
}
