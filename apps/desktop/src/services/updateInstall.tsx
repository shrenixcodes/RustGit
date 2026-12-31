import { createContext, useCallback, useContext, useMemo, useRef, type ReactNode } from "react";
import { useMutation } from "@tanstack/react-query";
import { ipc, type IpcError } from "./ipc";

interface InstallRequest {
  downloadUrl: string;
  assetName: string;
  assetDigest: string | null;
}

interface InstallState {
  install: (request: InstallRequest) => void;
  isPending: boolean;
  isSuccess: boolean;
  isError: boolean;
  error: IpcError | null;
}

const InstallContext = createContext<InstallState | null>(null);

/** One installation and its result are shared by the banner and settings. */
export function UpdateInstallProvider({ children }: { children: ReactNode }) {
  const active = useRef(false);
  const mutation = useMutation<void, IpcError, InstallRequest>({
    mutationFn: ({ downloadUrl, assetName, assetDigest }) => ipc.installUpdate(downloadUrl, assetName, assetDigest),
    onError: () => { active.current = false; },
    meta: {
      operation: "Install update",
      describe: (variables: unknown) => `Installing update (${(variables as InstallRequest).assetName})`,
    },
  });
  const install = useCallback(
    (request: InstallRequest): void => {
      if (active.current) return;
      active.current = true;
      mutation.mutate(request);
    },
    [mutation.mutate],
  );
  const value = useMemo<InstallState>(
    () => ({
      install,
      isPending: mutation.isPending,
      isSuccess: mutation.isSuccess,
      isError: mutation.isError,
      error: mutation.error,
    }),
    [install, mutation.isPending, mutation.isSuccess, mutation.isError, mutation.error],
  );
  return <InstallContext.Provider value={value}>{children}</InstallContext.Provider>;
}

export function useInstallUpdate(): InstallState {
  const context = useContext(InstallContext);
  if (context === null) throw new Error("UpdateInstallProvider is missing");
  return context;
}
