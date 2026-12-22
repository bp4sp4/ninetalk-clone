"use client";

import { useMemo, useState } from "react";
import { attachmentProblem, formatBytes, inSendOrder, isImageType, moved, totalProblem } from "@/lib/attachments";

const isPhoto = (file: File) => isImageType(file.type);

/** A small picture of a photo, to tell them apart when changing the order. */
function Thumb({ file }: { file: File }) {
  const url = useMemo(() => URL.createObjectURL(file), [file]);
  const done = () => URL.revokeObjectURL(url); // shown (or unreadable): the picture no longer needs it
  // eslint-disable-next-line @next/next/no-img-element -- a local file, not a page asset
  return <img src={url} alt="" className="h-10 w-10 shrink-0 rounded-lg object-cover" onLoad={done} onError={done} />;
}

/** Photos and files as a list, as many as wanted, in the order they are sent; `saved` are ones already stored (notices). */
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
    onChange(inSendOrder([...files, ...good], isPhoto));
    setRefused(bad);
  };
  const count = saved.length + files.length;
  const total = totalProblem([...saved, ...files].reduce((sum, file) => sum + file.size, 0));
  const photos = files.filter(isPhoto).length;
  // With stored ones (notices) the real order mixes in theirs: no numbers or arrows there.
  const ordered = saved.length === 0;
  const movable = (file: File) => ordered && (isPhoto(file) ? photos : files.length - photos) > 1;
  const arrow = (index: number, by: -1 | 1) => {
    const next = moved(files, index, by, isPhoto);
    const what = files[index].name;
    return (
      <button type="button" aria-label={`${what} ${by < 0 ? "앞으로" : "뒤로"}`} className="px-1 text-muted hover:text-foreground disabled:opacity-25" disabled={!next} onClick={() => next && onChange(next)}>
        {by < 0 ? "▲" : "▼"}
      </button>
    );
  };
  const row = (key: string, name: string, size: number, remove: () => void, file?: File, index?: number) => (
    <li key={key} className="flex items-center gap-2 rounded-xl bg-fill px-3 py-2 text-[15px]">
      {file && isPhoto(file) && <Thumb file={file} />}
      <span className="min-w-0 flex-1 truncate">
        {file && index !== undefined && ordered && <span className="mr-1.5 text-sm text-muted">{isPhoto(file) ? `사진 ${index + 1}` : `파일 ${index - photos + 1}`}</span>}
        {name}
      </span>
      <span className="text-xs text-muted">{formatBytes(size)}</span>
      {file && index !== undefined && movable(file) && (
        <span className="flex">
          {arrow(index, -1)}
          {arrow(index, 1)}
        </span>
      )}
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
          {files.map((file, index) => row(`${index}-${file.name}`, file.name, file.size, () => onChange(files.filter((_, i) => i !== index)), file, index))}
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
      {ordered && photos > 0 && files.length > photos && (
        <p className="mt-2 text-sm text-muted">사진을 먼저 보내고 파일을 보내요.{files.some(movable) ? " ▲▼로 같은 종류 안에서 순서를 바꿀 수 있어요." : ""}</p>
      )}
      {(refused || total) && (
        <p className="mt-2 text-sm text-danger" role="status">
          {refused ?? total}
        </p>
      )}
    </div>
  );
}
