import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import type { StatusSnapshot } from "../services/types";
import { useUi } from "../stores/ui";
import { LOOSE_END, useWorkspace, type NodeId } from "../stores/workspace";
import type { MessageFields } from "./CommitForm";
import type { CommitComposer } from "./useCommitComposer";

interface UseComposerTriggersOptions {
  composer: CommitComposer;
  status: StatusSnapshot;
  unfolded: NodeId | null;
  firstMounted: boolean;
  message: RefObject<MessageFields>;
  summaryInput: RefObject<HTMLInputElement | null>;
  setSearch: (value: string) => void;
  setDebounced: (value: string) => void;
  setFocus: (node: NodeId) => void;
  unfold: (node: NodeId | null) => void;
  onProgrammaticUnfold: () => void;
}

/** Handles global commit shortcuts, focus transfers into commit fields, and context-loading races. */
export function useComposerTriggers({
  composer,
  status,
  unfolded,
  firstMounted,
  message,
  summaryInput,
  setSearch,
  setDebounced,
  setFocus,
  unfold,
  onProgrammaticUnfold,
}: UseComposerTriggersOptions) {
  // Moves the keyboard to where the next commit is written: into its page when one is open, otherwise into the first
  // row, which has to be drawn first when somebody is far down in the history.
  const [writeNext, setWriteNext] = useState<keyof MessageFields | null>(null);
  useEffect(() => {
    if (writeNext === null) return;
    if (unfolded !== null && unfolded !== LOOSE_END) {
      setWriteNext(null);
      return;
    }
    const field: HTMLElement | null = unfolded === LOOSE_END ? message.current[writeNext] : summaryInput.current;
    if (field === null) return;
    field.focus();
    setWriteNext(null);
  }, [writeNext, unfolded, firstMounted, message, summaryInput]);

  const startWriting = useCallback(
    (page: boolean = useWorkspace.getState().unfolded !== null): void => {
      // Among search results there is no place for it.
      setSearch("");
      setDebounced("");
      if (page) {
        onProgrammaticUnfold();
        unfold(LOOSE_END);
      } else {
        setFocus(LOOSE_END);
      }
      setWriteNext("summary");
    },
    [setSearch, setDebounced, setFocus, unfold, onProgrammaticUnfold],
  );

  const request = useUi((state) => state.commitRequest);
  const answered = useRef<number>(request.at);
  useEffect(() => {
    if (request.at === answered.current) return;
    // Wait for commit context when amending so head OID and amendability are known before toggling.
    if (request.amend && composer.context.isPending) return;
    answered.current = request.at;
    if (request.amend && !composer.amending) composer.toggleAmend(true);
    startWriting();
  }, [request, composer, startWriting]);

  // The key for the next commit: it commits, or shows what is missing.
  const pressed = useUi((state) => state.commitPress);
  const heard = useRef<number>(pressed);
  useEffect(() => {
    if (pressed === heard.current) return;
    // Wait until commit context resolves so pressing Commit early does not falsely refuse or skip stage-all.
    if (composer.context.isPending) return;
    heard.current = pressed;
    const written: boolean = composer.draft.summary.trim() !== "";
    const conflicts: boolean = status.files.some((file) => file.conflicted);
    if (composer.canCommit || status.files.length === 0 || (written && !conflicts)) {
      // Far down in the history nobody would see what came of it.
      if (unfolded === null) setFocus(LOOSE_END);
      composer.submit();
    } else if (conflicts) {
      onProgrammaticUnfold();
      unfold(LOOSE_END);
    } else {
      // The second time it says what is missing.
      if (unfolded === LOOSE_END) composer.submit();
      startWriting(true);
    }
  }, [pressed, composer, status, unfolded, startWriting, setFocus, unfold, onProgrammaticUnfold]);

  return { startWriting, setWriteNext };
}
