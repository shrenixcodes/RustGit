import { create } from "zustand";

/** One sentence about what just happened, shown for a moment; what needs an answer stays until it has one. */
export interface Notice {
  id: number;
  text: string;
  tone: "done" | "attention";
  /** The one thing that helps now, such as "Pull" after a refused push. */
  action?: { label: string; run: () => void } | undefined;
}

interface NoticeState {
  /** Only the newest: older ones are in the activity list. */
  notice: Notice | null;
  dismiss: (id: number) => void;
}

export const useNotices = create<NoticeState>()((set) => ({
  notice: null,
  dismiss: (id) => set((state) => (state.notice?.id === id ? { notice: null } : state)),
}));

let nextId = 1;

export function notify(text: string, { tone = "done", action }: { tone?: Notice["tone"]; action?: Notice["action"] } = {}): void {
  useNotices.setState({ notice: { id: nextId++, text, tone, action } });
}
