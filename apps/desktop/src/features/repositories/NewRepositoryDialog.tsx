import { useRef, useState } from "react";
import { Button } from "../../components/Button";
import { Checkbox } from "../../components/Checkbox";
import { FormDialog } from "../../components/Dialog";
import { ErrorNotice } from "../../components/ErrorNotice";
import { FolderField } from "../../components/FolderField";
import { Input, Select } from "../../components/Input";
import { Field } from "../../components/Page";
import { PathText } from "../../components/PathText";
import { folderNameProblem, joinPath, likelyParentFolder, splitPath } from "../../services/folders";
import { useInitRepository, useRepositories } from "../../services/queries";
import type { RepositoryEntry } from "../../services/types";
import { usePreferences } from "../../stores/preferences";
import { useUi } from "../../stores/ui";
import { useWorkspace } from "../../stores/workspace";

type Choice = readonly [value: string, label: string];

const NONE = "none";
const IGNORED: readonly Choice[] = [
  [NONE, "Nothing"],
  ["node", "Node.js, TypeScript"],
  ["rust", "Rust"],
  ["python", "Python"],
  ["go", "Go"],
  ["cpp", "C, C++"],
  ["java", "Java"],
  ["general", "Files of the system and of editors"],
];
const LICENSES: readonly Choice[] = [
  [NONE, "None"],
  ["mit", "MIT"],
  ["apache-2.0", "Apache 2.0"],
  ["gpl-3.0", "GNU GPL 3.0"],
  ["bsd-3-clause", "BSD, 3 clauses"],
  ["unlicense", "The Unlicense (public domain)"],
];

/** Creates a repository in a new folder, or in one that is already there: what is in it stays as it is. */
export function NewRepositoryDialog() {
  const repositories = useRepositories();
  const create = useInitRepository();
  const existing: string | null = useUi((state) => state.formFolder);
  const [parent, setParent] = useState<string>(() => (existing === null ? likelyParentFolder(usePreferences.getState().parentFolder, repositories.data ?? []) : splitPath(existing).parent));
  const [name, setName] = useState<string>(() => (existing === null ? "" : splitPath(existing).name));
  const [description, setDescription] = useState<string>("");
  // A project that is already there usually has files of its own.
  const [readme, setReadme] = useState<boolean>(existing === null);
  const [ignored, setIgnored] = useState<string>(NONE);
  const [license, setLicense] = useState<string>(NONE);
  const first = useRef<HTMLInputElement>(null);

  const close = (): void => useUi.getState().setForm(null);
  const problem: string | null = folderNameProblem(name);
  const path: string = joinPath(parent.trim(), name);

  const submit = (files: boolean): void => {
    create.mutate(
      {
        path,
        description: description.trim() || undefined,
        readme: files && readme,
        gitignore: files && ignored !== NONE ? ignored : undefined,
        license: files && license !== NONE ? license : undefined,
      },
      {
        onSuccess: (created: RepositoryEntry) => {
          usePreferences.getState().setParentFolder(parent.trim());
          useWorkspace.getState().openRepository(created.id, created.path);
          useUi.setState({ form: null, sheet: null, openFailure: null });
        },
      },
    );
  };

  return (
    <FormDialog
      title="New repository"
      submitLabel={create.isPending ? "Creating…" : "Create repository"}
      ready={name.trim() !== "" && parent.trim() !== "" && problem === null}
      busy={create.isPending}
      wide
      initialFocus={first}
      onSubmit={() => submit(true)}
      onCancel={close}
    >
      <Field label="Name" hint={name.trim() !== "" && parent.trim() !== "" && <PathText path={path} className="block" />} problem={problem}>
        <Input ref={first} value={name} spellCheck={false} autoComplete="off" placeholder="my-project" onChange={(event) => setName(event.target.value)} />
      </Field>
      <FolderField label="Into the folder" value={parent} onChange={setParent} />
      <Field label="Description (optional)">
        <Input value={description} placeholder="What it is for, in one sentence" onChange={(event) => setDescription(event.target.value)} />
      </Field>
      <div className="grid gap-4 min-[560px]:grid-cols-2">
        <Choose label="Leave out of commits (.gitignore)" choices={IGNORED} value={ignored} onChange={setIgnored} />
        <Choose label="License" choices={LICENSES} value={license} onChange={setLicense} />
      </div>
      <Checkbox checked={readme} onChange={setReadme}>
        Begin with a README.md that has the name and the description
      </Checkbox>
      {create.error !== null && (
        <ErrorNotice
          title="The repository was not created"
          error={create.error}
          {...(create.error.kind === "identity_missing"
            ? {
                hint: "These files would be the first commit, and Git signs every commit with a name. Create the repository without them; RustGit asks for your name when you write the first commit.",
                actions: <Button onClick={() => submit(false)}>Create it without files</Button>,
              }
            : {})}
        />
      )}
    </FormDialog>
  );
}

function Choose({ label, choices, value, onChange }: { label: string; choices: readonly Choice[]; value: string; onChange: (value: string) => void }) {
  return (
    <Field label={label}>
      <Select value={value} onChange={(event) => onChange(event.target.value)}>
        {choices.map(([key, text]) => (
          <option key={key} value={key}>
            {text}
          </option>
        ))}
      </Select>
    </Field>
  );
}
