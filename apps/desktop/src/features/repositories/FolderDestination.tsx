import type { RefObject } from "react";
import { FolderField } from "../../components/FolderField";
import { Input } from "../../components/Input";
import { Field } from "../../components/Page";
import { PathText } from "../../components/PathText";
import { joinPath } from "../../services/folders";

interface FolderDestinationProps {
  parent: string;
  onParentChange: (value: string) => void;
  name: string;
  onNameChange: (value: string) => void;
  /** Resolved folder name used for the destination path preview (defaults to `name.trim()`). */
  resolvedName?: string;
  folderLabel?: string;
  nameLabel: string;
  namePlaceholder: string;
  nameRef?: RefObject<HTMLInputElement | null>;
  autoComplete?: string;
  problem: string | null;
  order?: "name-first" | "folder-first";
}

/** Shared parent-folder + folder-name destination fields with a live resolved `PathText` preview. */
export function FolderDestination({
  parent,
  onParentChange,
  name,
  onNameChange,
  resolvedName,
  folderLabel = "Into the folder",
  nameLabel,
  namePlaceholder,
  nameRef,
  autoComplete,
  problem,
  order = "folder-first",
}: FolderDestinationProps) {
  const previewName: string = resolvedName ?? name.trim();
  const folderField = <FolderField label={folderLabel} value={parent} onChange={onParentChange} />;
  const nameField = (
    <Field label={nameLabel} hint={previewName !== "" && parent.trim() !== "" && <PathText path={joinPath(parent.trim(), previewName)} className="block" />} problem={problem}>
      <Input
        {...(nameRef === undefined ? {} : { ref: nameRef })}
        value={name}
        spellCheck={false}
        {...(autoComplete === undefined ? {} : { autoComplete })}
        placeholder={namePlaceholder}
        onChange={(event) => onNameChange(event.target.value)}
      />
    </Field>
  );
  return order === "name-first" ? (
    <>
      {nameField}
      {folderField}
    </>
  ) : (
    <>
      {folderField}
      {nameField}
    </>
  );
}
