import { create } from "zustand";
import type { ErrorKind } from "../services/types";

/**
 * Operations the UI invoked on the backend, with their real outcome.
 * Fed by the TanStack mutation cache (`services/queries.ts`) and by the
 * network service; nothing here is synthesized.
 */

/** `stopped`: neither done nor failed, such as a merge with conflicts. Git waits for an answer. */
export type OperationOutcome = "running" | "succeeded" | "stopped" | "failed" | "cancelled";

export interface OperationRecord {
  id: number;
  label: string;
  repositoryId: number | null;
  startedAt: number;
  finishedAt: number | null;
  outcome: OperationOutcome;
  error: { kind: ErrorKind; message: string } | null;
  /** What an operation that stopped waits for. */
  waitsFor: string | null;
  /** Started by RustGit itself (auto-fetch): its failures are logged but not flagged. */
  background: boolean;
}

export const ACTIVITY_CAPACITY = 200;

interface ActivityState {
  operations: OperationRecord[];
  /** Failures recorded since the activity panel was last opened. */
  unseenFailures: number;
  started: (id: number, label: string, repositoryId: number | null, at?: number, background?: boolean) => void;
  finished: (id: number, error: { kind: ErrorKind; message: string } | null, at?: number, waitsFor?: string | null) => void;
  markSeen: () => void;
  clear: () => void;
}

export const useActivity = create<ActivityState>()((set) => ({
  operations: [],
  unseenFailures: 0,
  started: (id, label, repositoryId, at = Date.now(), background = false) =>
    set((state) => {
      const record: OperationRecord = {
        id,
        label,
        repositoryId,
        startedAt: at,
        finishedAt: null,
        outcome: "running",
        error: null,
        waitsFor: null,
        background,
      };
      // What still runs is never forgotten: its end has to find it.
      return { operations: [record, ...state.operations].filter((entry, index) => index < ACTIVITY_CAPACITY || entry.outcome === "running") };
    }),
  finished: (id, error, at = Date.now(), waitsFor = null) =>
    set((state) => {
      let failed = false;
      const operations: OperationRecord[] = state.operations.map((record: OperationRecord) => {
        if (record.id !== id || record.outcome !== "running") {
          return record;
        }
        // Somebody who cancels knows it already.
        const outcome: OperationOutcome = error === null ? (waitsFor === null ? "succeeded" : "stopped") : error.kind === "operation_cancelled" ? "cancelled" : "failed";
        failed = outcome === "failed" && !record.background;
        return { ...record, finishedAt: at, outcome, error: outcome === "failed" ? error : null, waitsFor };
      });
      return { operations, unseenFailures: state.unseenFailures + (failed ? 1 : 0) };
    }),
  markSeen: () => set({ unseenFailures: 0 }),
  clear: () => set((state) => ({ operations: state.operations.filter((record) => record.outcome === "running") })),
}));
