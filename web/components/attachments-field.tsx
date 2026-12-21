"use client";

import { useState } from "react";
import { attachmentProblem, formatBytes, totalProblem } from "@/lib/attachments";

/** Photos and files as a list, as many as wanted; `saved` are ones already stored (notices). */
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
  /** Files that cannot be sent, of those just chosen. */
  const [refused, setRefused] = useState<string | null>(null);
  const add = (chosen: File[]) => {
    const good = chosen.filter((file) => !attachmentProblem(file));
    const bad = chosen.map(attachmentProblem).find(Boolean) ?? null;
    onChange([...files, ...good]);
    setRefused(bad);
  };
  const count = saved.length + files.length;
  const total = totalProblem([...saved, ...files].reduce((sum, file) => sum + file.size, 0));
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
      {count > 0 && (
        <ul className="mb-2 space-y-1">
          {saved.map((file) => row(file.key, file.name, file.size, () => onRemoveSaved?.(file.key)))}
          {files.map((file, index) => row(`${index}-${file.name}`, file.name, file.size, () => onChange(files.filter((_, i) => i !== index))))}
        </ul>
      )}
      <label className="btn cursor-pointer">
        {count > 0 ? "+ 사진·파일 더 붙이기" : "+ 사진·파일 붙이기"}
        <input
          type="file"
          multiple
          className="sr-only"
          onChange={(event) => {
            add([...(event.target.files ?? [])]);
            event.target.value = "";
          }}
        />
      </label>
      {(refused || total) && (
        <p className="mt-2 text-sm text-danger" role="status">
          {refused ?? total}
        </p>
      )}
    </div>
  );
}
