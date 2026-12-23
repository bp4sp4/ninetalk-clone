"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { NoticeBar } from "@/components/notice-bar";
import { useAction } from "@/components/use-action";
import { addFriends } from "@/lib/actions";
import type { Group, SenderType } from "@/lib/data";
import { parseCsvNames, parseNames } from "@/lib/message";
import { FindFriend } from "./find-friend";
import { NewFriends, type Watch } from "./new-friends";

export type Way = "find" | "new" | "many";
const WAYS: Record<Way, string> = { find: "이름으로 찾기", new: "새로 생긴 친구", many: "한꺼번에 넣기" };
/** From the address; anything else is the first way. */
export const wayOf = (value: string | null, watched: boolean): Way => (value === "many" || (value === "new" && watched) ? value : "find");

/** Korean Excel saves CSV as CP949; fall back to it when UTF-8 decoding produces replacement characters. */
async function readCsv(file: File): Promise<string> {
  const bytes = await file.arrayBuffer();
  const utf8 = new TextDecoder("utf-8").decode(bytes);
  return utf8.includes("�") ? new TextDecoder("euc-kr").decode(bytes) : utf8;
}

/** Everything that adds KakaoTalk friends, apart from the list of those already here. */
export function AddFriends({ way, onWay, names, groups, watch, onAdded }: { way: Way; onWay: (way: Way) => void; /** Registered names, the latest first. */ names: string[]; groups: Group[]; /** null: not in the desktop app. */ watch: Watch | null; onAdded: (names: string[]) => void }) {
  const { pending, notice, setNotice, run } = useAction();
  const [senderType, setSenderType] = useState<SenderType>("Honorific");
  const [groupId, setGroupId] = useState("");
  const [pasted, setPasted] = useState("");
  const pastedNames = useMemo(() => [...new Set(parseNames(pasted))], [pasted]);
  const here = useMemo(() => new Set(names), [names]);
  const newCount = pastedNames.filter((name) => !here.has(name)).length;

  const add = (wanted: string[], onDone: () => void) =>
    run(
      () => addFriends(wanted, senderType, groupId ? Number(groupId) : undefined),
      () => {
        onAdded(wanted.map((name) => name.trim()).filter(Boolean));
        onDone();
      },
    );

  const importCsv = async (file: File | undefined) => {
    if (!file) return;
    const read = parseCsvNames(await readCsv(file));
    setPasted(read.join("\n"));
    setNotice({ tone: "ok", text: `${file.name}에서 ${read.length}명을 읽었습니다. 이름을 확인한 뒤 추가해 주세요.` });
  };

  const options = (
    <div className="flex flex-wrap gap-2">
      <select className="input w-auto" aria-label="추가할 친구의 말투" value={senderType} onChange={(event) => setSenderType(event.target.value as SenderType)}>
        <option value="Honorific">존댓말로 보내기</option>
        <option value="TalkDown">반말로 보내기</option>
      </select>
      <select className="input w-auto" aria-label="추가할 친구를 넣을 그룹" value={groupId} onChange={(event) => setGroupId(event.target.value)}>
        <option value="">그룹에 안 넣기</option>
        {groups.map((group) => (
          <option key={group.id} value={group.id}>
            {group.label} 그룹에 넣기
          </option>
        ))}
      </select>
    </div>
  );

  return (
    <div className="space-y-5">
      <NoticeBar notice={notice} onClose={() => setNotice(null)} />
      <section className="card px-5 pt-2 pb-6">
        <div className="mb-5 flex flex-wrap gap-x-6 border-b border-border" role="group" aria-label="추가하는 방법">
          {(Object.keys(WAYS) as Way[])
            .filter((key) => key !== "new" || watch)
            .map((key) => (
              <button key={key} type="button" className="-mb-px flex min-h-12 shrink-0 items-center gap-1.5 border-b-2 border-transparent text-base font-medium text-muted hover:text-foreground aria-pressed:border-foreground aria-pressed:font-bold aria-pressed:text-foreground" aria-pressed={way === key} onClick={() => (setNotice(null), onWay(key))}>
                {WAYS[key]}
                {key === "new" && watch !== null && watch.doubtful.length > 0 && <span className="text-accent">{watch.doubtful.length}</span>}
              </button>
            ))}
        </div>

        {/* Out of sight, not gone: a search, a reading or a pasted list goes on while another way is looked at. */}
        <div hidden={way !== "find"}>
          <FindFriend names={names} pending={pending} options={options} onAdd={(name, onDone) => add([name], onDone)} />
        </div>
        {watch && (
          <div hidden={way !== "new"}>
            <NewFriends watch={watch} groups={groups} onAdded={onAdded} />
          </div>
        )}
        <div hidden={way !== "many"}>
          <h2 className="text-[17px] font-bold">이름 여러 개 붙여넣기</h2>
          <p className="mt-1 text-sm text-body">카톡에 보이는 이름 그대로 한 줄에 한 명씩 넣어 주세요. 엑셀에서 복사해도 돼요.</p>
          <form
            className="mt-4 space-y-3"
            onSubmit={(event) => {
              event.preventDefault();
              add(pastedNames, () => setPasted(""));
            }}
          >
            <textarea className="input min-h-32" aria-label="추가할 이름들" placeholder={"홍길동1234\n김철수5678"} value={pasted} onChange={(event) => setPasted(event.target.value)} />
            {options}
            <div className="flex flex-wrap items-center gap-2">
              <button type="submit" className="btn btn-primary" disabled={pending || pastedNames.length === 0}>
                {newCount > 0 ? `${newCount}명 추가` : "추가"}
              </button>
              <label className="btn cursor-pointer focus-within:outline-2 focus-within:outline-accent">
                CSV 파일에서 가져오기
                <input
                  type="file"
                  accept=".csv,.txt,text/csv,text/plain"
                  className="sr-only"
                  onChange={(event) => {
                    importCsv(event.target.files?.[0]);
                    event.target.value = "";
                  }}
                />
              </label>
              {pastedNames.length > newCount && <span className="text-sm text-muted">{pastedNames.length - newCount}명은 이미 있는 친구예요.</span>}
            </div>
          </form>
          <div className="mt-6 flex flex-wrap items-center gap-x-4 gap-y-3 border-t border-border pt-5">
            <div className="min-w-60 flex-1">
              <h2 className="text-[17px] font-bold">카톡 친구 불러오기</h2>
              <p className="mt-1 text-sm text-body">처음 쓸 때 한 번 하면 돼요. 윈도우에서는 친구가 1,000명이면 20분 넘게 걸릴 수 있어요.</p>
            </div>
            <Link href="/friends/import" className="btn btn-kakao">
              불러오기
            </Link>
          </div>
        </div>
      </section>
    </div>
  );
}
