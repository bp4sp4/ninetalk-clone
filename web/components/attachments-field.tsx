"use client";

import { formatBytes, MAX_ATTACHMENTS } from "@/lib/attachments";

/** Photos and files as a list; `saved` are ones already stored (notices). */
export function AttachmentsField({
  files,
  onChange,
  saved = [],
  onRemoveSaved,
}: {
  files: File[];
  onChange: (files: File[]) => void;
  saved?: { key: string; name: string; size: number }[];
  onRemoveSaved?: (key: string) => void;
}) {
  const row = (key: string, name: string, size: number, remove: () => void) => (
    <li key={key} className="flex items-center gap-2 rounded-xl bg-fill px-4 py-2.5 text-[15px]">
      <span className="min-w-0 flex-1 truncate">{name}</span>
      <span className="text-xs text-muted">{formatBytes(size)}</span>
      <button type="button" aria-label={`${name} 빼기`} className="text-muted hover:text-foreground" onClick={remove}>
        ✕
      </button>
    </li>
  );
  return (
    <div>
      {saved.length + files.length > 0 && (
        <ul className="mb-2 space-y-1">
          {saved.map((file) => row(file.key, file.name, file.size, () => onRemoveSaved?.(file.key)))}
          {files.map((file, index) => row(`${index}-${file.name}`, file.name, file.size, () => onChange(files.filter((_, i) => i !== index))))}
        </ul>
      )}
      {saved.length + files.length < MAX_ATTACHMENTS && (
        <label className="btn cursor-pointer">
          + 이미지·파일 붙이기
          <input
            type="file"
            multiple
            className="sr-only"
            onChange={(event) => {
              onChange([...files, ...(event.target.files ?? [])]);
              event.target.value = "";
            }}
          />
        </label>
      )}
    </div>
  );
}
