import { pickFolder } from "../services/folders";
import { Button } from "./Button";
import { Input } from "./Input";
import { Field } from "./Page";

interface FolderFieldProps {
  label: string;
  value: string;
  onChange: (path: string) => void;
  placeholder?: string;
}

/** A folder on this computer: typed, or chosen in the system's own dialog. */
export function FolderField({ label, value, onChange, placeholder = "Choose a folder" }: FolderFieldProps) {
  const browse = async (): Promise<void> => {
    const chosen: string | null = await pickFolder(label, value.trim());
    if (chosen !== null) onChange(chosen);
  };
  return (
    <div className="flex items-end gap-2">
      <Field label={label} className="min-w-0 flex-1">
        <Input value={value} spellCheck={false} placeholder={placeholder} onChange={(event) => onChange(event.target.value)} />
      </Field>
      <Button onClick={() => void browse()} className="h-8">
        Browse…
      </Button>
    </div>
  );
}
