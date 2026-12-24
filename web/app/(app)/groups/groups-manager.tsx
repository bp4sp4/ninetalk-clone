"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import { PickedOutside } from "@/components/picked-outside";
import { useConfirm } from "@/components/confirm-sheet";
import { HistorySheet } from "@/components/history-sheet";
import { NoticeBar } from "@/components/notice-bar";
import { useAction } from "@/components/use-action";
import { addFriends, addToGroup, createGroups, deleteGroup, moveGroup, moveToGroup, removeFromGroup, renameGroup, updateFriend } from "@/lib/actions";
import type { Friend, Group, LastSent } from "@/lib/data";
import { innermost } from "@/lib/groups";
import { parseNames } from "@/lib/message";
import { putPick, useSent } from "@/lib/pick";

const PAGE_SIZE = 100;
const FOUND_MOST = 30;
/** The usual way from a first question to a student; offered while there is no group yet. */
const STARTERS = ["신규 문의", "상담 중", "등록 예정", "보류"];

/** A group's id, or the friends in no group. The list of all friends is the page 카톡 친구. */
type View = number | "none";

function agoText(last: LastSent | undefined, today: string) {
  if (!last) return "보낸 적 없음";
  const { day, unsure } = last;
  const days = Math.round((Date.parse(today) - Date.parse(day)) / 86_400_000);
  const when = days <= 0 ? "오늘" : days === 1 ? "어제" : `${days}일 전`;
  return unsure ? `${when} · 갔는지 확인 필요` : `${when} 보냄`;
}

/** Asks which group. Buttons, not a menu that acts at once: on Windows an arrow key alone changes a closed menu. */
function GroupSheet({ title, groups, from, within, onChoose, onClose }: { title: string; groups: Group[]; /** The group they are in now, which they can also stay in. */ from: string | null; /** It has subgroups they may be in. */ within: boolean; onChoose: (groupId: number, keep: boolean) => void; onClose: () => void }) {
  const [keep, setKeep] = useState(false);
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (!dialog.open) dialog.showModal();
    return () => dialog.close();
  }, []);
  return (
    <dialog
      ref={ref}
      className="sheet"
      aria-labelledby="group-sheet-title"
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
    >
      <h2 id="group-sheet-title" className="text-xl leading-snug font-bold">
        {title}
      </h2>
      <ul className="mt-4 max-h-[50vh] space-y-2 overflow-y-auto">
        {groups.map((item) => (
          <li key={item.id}>
            <button type="button" className="btn min-h-12 w-full justify-between" onClick={() => onChoose(item.id, keep)}>
              <span className="truncate">{item.label}</span>
              <span className="text-sm font-normal text-muted">{item.memberCount}명</span>
            </button>
          </li>
        ))}
      </ul>
      {from !== null && (
        <label className="mt-4 flex cursor-pointer items-center gap-3 text-[15px]">
          <input type="checkbox" className="check" checked={keep} onChange={(event) => setKeep(event.target.checked)} />
          <span>{within ? `지금 있는 ‘${from}’ 그룹과 소그룹에도 그대로 두기` : `‘${from}’ 그룹에도 그대로 두기`}</span>
        </label>
      )}
      <button type="button" className="btn mt-4 w-full" onClick={onClose}>
        취소
      </button>
    </dialog>
  );
}

export function GroupsManager({
  groups,
  friends,
  lastSent,
  studentNames,
  writePage,
  today,
}: {
  groups: Group[];
  friends: Friend[];
  /** By KakaoTalk name. */
  lastSent: Record<string, LastSent>;
  /** KakaoTalk names of the students taking courses now. */
  studentNames: string[];
  /** Where a message to them is written: the plain page while there are no students to show. */
  writePage: "/students" | "/compose";
  today: string;
}) {
  const { pending, notice, setNotice, run } = useAction();
  const { ask, sheet } = useConfirm();
  const router = useRouter();

  const [chosen, setChosen] = useState<View | null>(null);
  /** The name of the group being made; null: the form is closed. */
  const [newName, setNewName] = useState<string | null>(null);
  /** The same for a subgroup of the group shown. */
  const [newInside, setNewInside] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [oldestFirst, setOldestFirst] = useState(false);
  /** Of a group with subgroups: only those in none of them. */
  const [looseOnly, setLooseOnly] = useState(false);
  const [visible, setVisible] = useState(PAGE_SIZE);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [adding, setAdding] = useState(false);
  const [addQuery, setAddQuery] = useState("");
  const [pasted, setPasted] = useState<string | null>(null);
  /** The people a group is being chosen for. */
  const [placing, setPlacing] = useState<{ ids: number[]; who: string } | null>(null);
  const [history, setHistory] = useState<string | null>(null);
  const [memo, setMemo] = useState<{ id: number; text: string } | null>(null);

  // The group shown may have been deleted.
  const view: View = chosen !== null && (typeof chosen === "string" || groups.some((item) => item.id === chosen)) ? chosen : (groups[0]?.id ?? "none");
  const group = typeof view === "number" ? groups.find((item) => item.id === view)! : null;
  const inside = useMemo(() => groups.filter((item) => item.parentId === group?.id), [groups, group]);
  const outer = group?.parentId ? groups.find((item) => item.id === group.parentId)! : null;
  /** Inside the group shown, the name of a subgroup is enough. */
  const groupNames = useMemo(() => new Map(groups.map((item) => [item.id, item.parentId !== null && item.parentId === group?.id ? item.name : item.label])), [groups, group]);
  const students = useMemo(() => new Set(studentNames), [studentNames]);
  const ungrouped = useMemo(() => friends.filter((friend) => friend.groupIds.length === 0).length, [friends]);

  const people = useMemo(
    () => friends.filter((friend) => (view === "none" ? friend.groupIds.length === 0 : friend.groupIds.includes(view))),
    [friends, view],
  );
  const loose = useMemo(() => (inside.length > 0 ? people.filter((friend) => !inside.some((item) => friend.groupIds.includes(item.id))) : []), [people, inside]);
  const onlyLoose = looseOnly && inside.length > 0;
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    const from = onlyLoose ? loose : people;
    const found = q ? from.filter((friend) => friend.name.toLowerCase().includes(q) || friend.memo.toLowerCase().includes(q)) : from;
    return oldestFirst ? [...found].sort((a, b) => (lastSent[a.name]?.day ?? "").localeCompare(lastSent[b.name]?.day ?? "")) : found;
  }, [people, loose, onlyLoose, query, oldestFirst, lastSent]);
  const found = useMemo(() => {
    const q = addQuery.trim().toLowerCase();
    return q && group ? friends.filter((friend) => !friend.groupIds.includes(group.id) && friend.name.toLowerCase().includes(q)) : [];
  }, [friends, group, addQuery]);

  // Ticks stay when the search or the group changes; PickedOutside names the ones out of sight.
  const checked = friends.filter((friend) => selected.has(friend.id));
  const inList = new Set(shown.map((friend) => friend.id));
  const outside = checked.filter((friend) => !inList.has(friend.id));
  const allChecked = shown.length > 0 && shown.every((friend) => selected.has(friend.id));
  /** Only people of this group can be moved out of it. */
  const members = group ? checked.filter((friend) => friend.groupIds.includes(group.id)) : checked;
  const some = members.length < checked.length ? `${members.length}명 ` : "";
  useSent(() => setSelected(new Set()));
  const untick = (ids: number[]) => setSelected((current) => new Set([...current].filter((id) => !ids.includes(id))));

  const open = (next: View) => {
    setChosen(next);
    setNewInside(null);
    setRenaming(null);
    setLooseOnly(false);
    setQuery("");
    setVisible(PAGE_SIZE);
    setAdding(false);
    setAddQuery("");
    setPasted(null);
    setMemo(null);
    setNotice(null);
  };
  const toggle = (id: number) =>
    setSelected((current) => {
      const next = new Set(current);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  const create = (names: string[], parentId: number | null = null) =>
    run(
      () => createGroups(names, parentId),
      (result) => {
        setNewName(null);
        open(result.id!);
        setAdding(true);
      },
    );
  const move = (id: number, direction: "up" | "down") => {
    setChosen(view); // until one is clicked it is the first group's list that shows: it must not change under the user
    run(() => moveGroup(id, direction));
  };
  const putIn = (toId: number, keep: boolean) => {
    if (!placing) return;
    const { ids } = placing;
    setPlacing(null);
    const done = () => untick(ids);
    if (group && !keep) run(() => moveToGroup(group.id, toId, ids), done);
    else run(() => addToGroup(toId, ids), done);
  };
  const write = (receivers: Friend[]) => {
    const inGroup = group !== null && receivers.every((friend) => friend.groupIds.includes(group.id));
    const whole = inGroup && receivers.length === people.length; // also when all were ticked
    putPick({ groupId: whole ? group.id : null, title: whole ? group.label : inGroup ? `${group.label}에서 고른 사람` : "고른 친구", friends: receivers.map(({ id, name }) => ({ id, name })) });
    router.push(writePage);
  };
  const saveMemo = () => {
    if (!memo) return;
    const { id, text } = memo;
    setMemo(null);
    if ((friends.find((friend) => friend.id === id)?.memo ?? "") !== text.trim()) run(() => updateFriend(id, { memo: text.trim() }));
  };

  const others = groups.filter((item) => item.id !== group?.id);
  const tab = (key: View, name: string, count: number) => (
    <button
      type="button"
      aria-current={view === key ? "true" : undefined}
      className={`flex min-h-11 w-full items-center gap-2 rounded-xl px-3.5 text-left text-base ${view === key ? "bg-accent font-bold text-white" : "bg-fill font-medium text-foreground hover:bg-fill-strong"}`}
      onClick={() => open(key)}
    >
      <span className="min-w-0 flex-1 truncate">{name}</span>
      <span className="text-sm font-normal">{count}명</span>
    </button>
  );
  const names = pasted === null ? [] : parseNames(pasted);

  return (
    <div>
      {sheet}
      {history !== null && <HistorySheet name={history} onClose={() => setHistory(null)} />}
      {placing && (
        <GroupSheet
          title={group ? `${placing.who}을 어느 그룹으로 옮길까요?` : `${placing.who}을 어느 그룹에 넣을까요?`}
          groups={others}
          from={group?.label ?? null}
          within={inside.length > 0}
          onChoose={putIn}
          onClose={() => setPlacing(null)}
        />
      )}
      <NoticeBar notice={notice} onClose={() => setNotice(null)} />
      <div className="grid items-start gap-4 lg:grid-cols-[20rem_minmax(0,1fr)]">
        <section className="card p-4 lg:sticky lg:top-6" aria-label="그룹 고르기">
          {newName === null ? (
            <button type="button" className="btn btn-primary btn-big" disabled={pending} onClick={() => setNewName("")}>
              + 그룹 만들기
            </button>
          ) : (
            <form
              className="rounded-2xl border-2 border-accent p-3"
              onSubmit={(event) => {
                event.preventDefault();
                if (newName.trim()) create([newName]);
              }}
            >
              <label className="text-[15px] font-bold">
                새 그룹 이름
                <input className="input mt-1.5 font-normal" placeholder="예: 1월 상담" value={newName} autoFocus maxLength={30} onChange={(event) => setNewName(event.target.value)} onKeyDown={(event) => event.key === "Escape" && setNewName(null)} />
              </label>
              <div className="mt-2 flex gap-2">
                <button type="submit" className="btn btn-primary flex-1 font-bold" disabled={pending || !newName.trim()}>
                  만들기
                </button>
                <button type="button" className="btn" onClick={() => setNewName(null)}>
                  취소
                </button>
              </div>
            </form>
          )}
          {groups.length > 0 && (
            <div className="mt-4 mb-1.5 flex items-baseline gap-2 px-1">
              <h2 className="text-[17px] font-bold">내 그룹 {groups.filter((item) => item.parentId === null).length}개</h2>
              {groups.length > 1 && <p className="ml-auto text-sm text-muted">▲▼로 순서 바꾸기</p>}
            </div>
          )}
          <ul className="max-h-[50vh] space-y-1.5 overflow-y-auto">
            {groups.map((item) => {
              const siblings = groups.filter((other) => other.parentId === item.parentId);
              const index = siblings.indexOf(item);
              return (
                <li key={item.id} className={`flex items-center gap-1 ${item.parentId === null ? "" : "ml-3 border-l-2 border-border pl-2"}`}>
                  <div className="min-w-0 flex-1">{tab(item.id, item.name, item.memberCount)}</div>
                  {siblings.length > 1 && (
                    <>
                      <button type="button" className="btn min-h-11 px-2.5" aria-label={`${item.label} 위로`} title="위로" disabled={pending || index === 0} onClick={() => move(item.id, "up")}>
                        ▲
                      </button>
                      <button type="button" className="btn min-h-11 px-2.5" aria-label={`${item.label} 아래로`} title="아래로" disabled={pending || index === siblings.length - 1} onClick={() => move(item.id, "down")}>
                        ▼
                      </button>
                    </>
                  )}
                </li>
              );
            })}
          </ul>
          {groups.length === 0 && (
            <div className="mt-3 rounded-2xl bg-accent-soft p-4 text-[15px]">
              <p className="font-bold">아직 그룹이 없어요</p>
              <p className="mt-1 text-sm text-body">가망 관리에 많이 쓰는 그룹 {STARTERS.length}개를 한 번에 만들 수 있어요. 이름은 나중에 바꿀 수 있어요.</p>
              <button type="button" className="btn btn-primary mt-3 w-full whitespace-normal" disabled={pending} onClick={() => create(STARTERS)}>
                {STARTERS.join(" · ")} 만들기
              </button>
            </div>
          )}
          <div className="mt-4 space-y-1.5 border-t border-border pt-4">
            {tab("none", "그룹 없는 친구", ungrouped)}
          </div>
        </section>

        <section className="card min-w-0 p-5" aria-label="그룹 사람들">
          {renaming !== null && group ? (
            <form
              className="flex flex-wrap gap-2"
              onSubmit={(event) => {
                event.preventDefault();
                run(() => renameGroup(group.id, renaming), () => setRenaming(null));
              }}
            >
              <input className="input max-w-xs" aria-label="그룹 이름" value={renaming} autoFocus maxLength={30} onChange={(event) => setRenaming(event.target.value)} onKeyDown={(event) => event.key === "Escape" && setRenaming(null)} />
              <button type="submit" className="btn btn-primary" disabled={pending || !renaming.trim()}>
                저장
              </button>
              <button type="button" className="btn" onClick={() => setRenaming(null)}>
                취소
              </button>
            </form>
          ) : (
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="mr-auto text-xl font-bold">
                {group ? group.label : "그룹 없는 친구"} <span className="text-accent">{people.length}명</span>
              </h2>
              {group && (
                <>
                  <button type="button" className="btn" aria-expanded={adding} onClick={() => (setAdding(!adding), setQuery(""), setAddQuery(""), setPasted(null))}>
                    {adding ? "넣기 끝내기" : "사람 넣기"}
                  </button>
                  <button type="button" className="btn btn-primary" disabled={pending || people.length === 0} onClick={() => write(people)}>
                    {people.length > 0 ? `${people.length}명 모두에게 카톡 쓰기` : "카톡 쓰기"}
                  </button>
                </>
              )}
            </div>
          )}
          {group && renaming === null && (
            <div className="mt-3 flex flex-wrap gap-2">
              <button type="button" className="btn" onClick={() => setRenaming(group.name)}>
                이름 바꾸기
              </button>
              <button
                type="button"
                className="btn text-danger"
                disabled={pending}
                onClick={async () => {
                  if (await ask({
                    title: `‘${group.label}’ 그룹을 삭제할까요?`,
                    body: outer
                      ? `소그룹만 없어지고, 사람들은 ‘${outer.name}’ 그룹에 그대로 남습니다.`
                      : inside.length > 0
                        ? `그룹만 없어지고, 카톡 친구와 메모는 그대로 남습니다. 안에 있는 소그룹 ${inside.length}개는 없어지지 않고 따로 남습니다.`
                        : "그룹만 없어지고, 카톡 친구와 메모는 그대로 남습니다.",
                    yes: "삭제",
                  })) run(() => deleteGroup(group.id), () => setChosen(outer?.id ?? null));
                }}
              >
                그룹 삭제
              </button>
            </div>
          )}

          {group && !outer && renaming === null && (
            <div className="mt-3 flex flex-wrap items-center gap-2" role="group" aria-label="소그룹">
              {inside.map((item) => (
                <button key={item.id} type="button" className="chip min-h-11" onClick={() => open(item.id)}>
                  {item.name} {item.memberCount}명
                </button>
              ))}
              {inside.length > 0 && (loose.length > 0 || onlyLoose) && (
                <button
                  type="button"
                  className="chip min-h-11"
                  aria-pressed={onlyLoose}
                  onClick={() => {
                    setLooseOnly(!onlyLoose);
                    setVisible(PAGE_SIZE);
                  }}
                >
                  소그룹 없는 사람 {loose.length}명
                </button>
              )}
              {newInside === null ? (
                <button type="button" className="btn" disabled={pending} onClick={() => setNewInside("")}>
                  + 소그룹 만들기
                </button>
              ) : (
                <form
                  className="flex flex-wrap gap-2"
                  onSubmit={(event) => {
                    event.preventDefault();
                    if (newInside.trim()) create([newInside], group.id);
                  }}
                >
                  <input
                    className="input max-w-56"
                    aria-label={`‘${group.name}’ 안에 만들 소그룹 이름`}
                    placeholder="소그룹 이름 (예: 1월 문의)"
                    value={newInside}
                    autoFocus
                    maxLength={30}
                    onChange={(event) => setNewInside(event.target.value)}
                    onKeyDown={(event) => event.key === "Escape" && setNewInside(null)}
                  />
                  <button type="submit" className="btn btn-primary" disabled={pending || !newInside.trim()}>
                    만들기
                  </button>
                  <button type="button" className="btn" onClick={() => setNewInside(null)}>
                    취소
                  </button>
                </form>
              )}
            </div>
          )}

          {group && adding && (
            <div className="mt-4 rounded-2xl bg-accent-soft p-4">
              {pasted === null ? (
                <>
                  <input className="input bg-surface" type="search" placeholder="넣을 사람 이름으로 찾기" aria-label="넣을 사람 찾기" autoFocus value={addQuery} onChange={(event) => setAddQuery(event.target.value)} />
                  {addQuery.trim() !== "" && (
                    <div className="mt-3 flex flex-wrap items-center gap-1.5">
                      {found.slice(0, FOUND_MOST).map((friend) => (
                        <button key={friend.id} type="button" className="chip bg-surface" disabled={pending} onClick={() => run(() => addToGroup(group.id, [friend.id]))}>
                          + {friend.name}
                        </button>
                      ))}
                      {found.length === 0 && <p className="text-sm text-body">넣을 수 있는 친구가 없어요. 이미 이 그룹에 있거나, 아직 불러오지 않은 카톡 친구예요.</p>}
                      {found.length > 1 && (
                        <button
                          type="button"
                          className="btn btn-primary px-3 py-1.5 text-sm"
                          disabled={pending}
                          onClick={async () => {
                            if (await ask({ title: `${found.length}명을 모두 넣을까요?`, body: `이름에 ‘${addQuery.trim()}’이(가) 들어간 카톡 친구 ${found.length}명이 ‘${group.label}’ 그룹에 들어가요.${found.length > FOUND_MOST ? ` 화면에는 ${FOUND_MOST}명까지만 보여요.` : ""}`, yes: "모두 넣기" }))
                              run(() => addToGroup(group.id, found.map((friend) => friend.id)), () => setAddQuery(""));
                          }}
                        >
                          찾은 {found.length}명 모두 넣기
                        </button>
                      )}
                    </div>
                  )}
                  <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-sm font-medium text-accent">
                    <button type="button" className="underline-offset-2 hover:underline" onClick={() => setPasted("")}>
                      이름 여러 개 붙여 넣기
                    </button>
                    {outer && (
                      <button type="button" className="underline-offset-2 hover:underline" onClick={() => (open(outer.id), setLooseOnly(true))}>
                        ‘{outer.name}’ 그룹 사람 중에서 고르기
                      </button>
                    )}
                    <button type="button" className="underline-offset-2 hover:underline" onClick={() => open("none")}>
                      그룹 없는 친구에서 고르기
                    </button>
                    <Link href="/friends?add=find" className="underline-offset-2 hover:underline">
                      새 친구 추가
                    </Link>
                  </div>
                </>
              ) : (
                <form
                  onSubmit={(event) => {
                    event.preventDefault();
                    run(() => addFriends(names, "Honorific", group.id), () => setPasted(null));
                  }}
                >
                  <textarea className="input min-h-32 bg-surface" aria-label="넣을 이름들" placeholder={"카톡에 보이는 이름을 한 줄에 한 명씩\n홍길동\n김철수"} autoFocus value={pasted} onChange={(event) => setPasted(event.target.value)} />
                  <p className="mt-1.5 text-sm text-body">등록되지 않은 이름은 카톡 친구로 새로 등록합니다. 카톡에 보이는 이름과 똑같아야 보낼 수 있어요.</p>
                  <div className="mt-2.5 flex gap-2">
                    <button type="submit" className="btn btn-primary" disabled={pending || names.length === 0}>
                      {names.length}명 넣기
                    </button>
                    <button type="button" className="btn bg-surface" onClick={() => setPasted(null)}>
                      취소
                    </button>
                  </div>
                </form>
              )}
            </div>
          )}

          {/* One search at a time: while people are being put in, the one above is for them. */}
          <div className="mt-4 flex flex-wrap gap-2" hidden={group !== null && adding}>
            <input
              className="input min-w-48 flex-1"
              type="search"
              placeholder="이름이나 메모로 찾기"
              aria-label="이 목록에서 찾기"
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
                setVisible(PAGE_SIZE);
              }}
            />
            <button type="button" className="chip min-h-11" aria-pressed={oldestFirst} onClick={() => setOldestFirst(!oldestFirst)}>
              연락한 지 오래된 순
            </button>
          </div>

          {(shown.length > 0 || checked.length > 0) && (
            <div className="sticky top-0 z-10 mt-3 flex min-h-13 flex-wrap items-center gap-2 bg-surface py-1.5 pl-2">
              <label className="mr-auto flex cursor-pointer items-center gap-3 text-[15px] font-medium">
                <input type="checkbox" className="check" disabled={shown.length === 0} checked={allChecked} onChange={() => (allChecked ? untick([...inList]) : setSelected(new Set([...selected, ...inList])))} />
                {checked.length > 0 ? <strong className="text-accent">{checked.length}명 고름</strong> : `${shown.length}명 모두 고르기`}
              </label>
              {checked.length > 0 && (
                <>
                  <button type="button" className="text-sm text-muted underline-offset-2 hover:underline" onClick={() => setSelected(new Set())}>
                    선택 해제
                  </button>
                  {others.length > 0 && members.length > 0 && (
                    <button type="button" className="btn" disabled={pending} onClick={() => setPlacing({ ids: members.map((friend) => friend.id), who: `${members.length}명` })}>
                      {group ? `${some}${inside.length > 0 ? "소그룹·다른 그룹으로" : "다른 그룹으로"}` : "그룹에 넣기"}
                    </button>
                  )}
                  {group && members.length > 0 && (
                    <button type="button" className="btn" disabled={pending} onClick={() => run(() => removeFromGroup(group.id, members.map((friend) => friend.id)), () => untick(members.map((friend) => friend.id)))}>
                      {some}{outer ? "소그룹에서 빼기" : "그룹에서 빼기"}
                    </button>
                  )}
                  <button type="button" className="btn btn-primary" disabled={pending} onClick={() => write(checked)}>
                    {checked.length}명에게 카톡 쓰기
                  </button>
                </>
              )}
            </div>
          )}

          <PickedOutside people={outside} onRemove={untick} />

          <ul className="mt-1">
            {shown.slice(0, visible).map((friend) => {
              const elsewhere = innermost(friend.groupIds, groups).filter((id) => id !== group?.id);
              return (
                <li key={friend.id} className={`flex items-start gap-3 rounded-2xl px-2 py-2.5 ${selected.has(friend.id) ? "bg-accent-soft" : "hover:bg-fill"}`}>
                  <input type="checkbox" className="check mt-0.5" aria-label={`${friend.name} 고르기`} checked={selected.has(friend.id)} onChange={() => toggle(friend.id)} />
                  <div className="min-w-0 flex-1">
                    <p className="flex flex-wrap items-center gap-1.5">
                      <button type="button" className="text-left text-base font-bold" onClick={() => toggle(friend.id)}>
                        {friend.name}
                      </button>
                      {students.has(friend.name) && <span className="tag bg-ok-soft text-ok">SD 학생</span>}
                      {friend.duplicateCount > 1 && <span className="tag bg-warn-soft text-warn">같은 이름 {friend.duplicateCount}명</span>}
                      {elsewhere.map((id) => (
                        <span key={id} className="tag bg-fill-strong text-body">
                          {groupNames.get(id)}
                        </span>
                      ))}
                    </p>
                    {memo?.id === friend.id ? (
                      <input
                        className="input mt-1.5 border-border bg-surface py-1.5"
                        aria-label={`${friend.name} 메모`}
                        placeholder="예: 사회복지사 문의, 1월에 다시 연락"
                        autoFocus
                        maxLength={200}
                        value={memo.text}
                        onChange={(event) => setMemo({ id: friend.id, text: event.target.value })}
                        onBlur={saveMemo}
                        onKeyDown={(event) => {
                          if (event.nativeEvent.isComposing) return; // Enter that only ends a Korean letter
                          if (event.key === "Enter") saveMemo();
                          if (event.key === "Escape") setMemo(null);
                        }}
                      />
                    ) : (
                      <button type="button" className={`mt-0.5 block text-left text-sm break-words underline-offset-2 hover:underline ${friend.memo ? "text-body" : "text-muted"}`} onClick={() => setMemo({ id: friend.id, text: friend.memo })}>
                        {friend.memo || "메모 쓰기"}
                      </button>
                    )}
                  </div>
                  <div className="flex shrink-0 flex-col items-end gap-1">
                    {lastSent[friend.name] ? (
                      <button type="button" className="text-xs text-muted underline-offset-2 hover:underline" title="보낸 내역 보기" onClick={() => setHistory(friend.name)}>
                        {agoText(lastSent[friend.name], today)}
                      </button>
                    ) : (
                      <span className="text-xs text-muted">{agoText(undefined, today)}</span>
                    )}
                    {others.length > 0 && (
                      <button type="button" className="text-sm font-medium text-accent underline-offset-2 hover:underline" disabled={pending} onClick={() => setPlacing({ ids: [friend.id], who: `${friend.name}님` })}>
                        {group ? "옮기기" : "그룹에 넣기"}
                      </button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
          {shown.length > visible && (
            <button type="button" className="btn mt-3 w-full" onClick={() => setVisible((count) => count + PAGE_SIZE)}>
              {shown.length - visible}명 더 보기
            </button>
          )}
          {shown.length === 0 && (
            <div className="py-14 text-center text-[15px] text-muted">
              {friends.length === 0 ? (
                <>
                  <p>아직 카톡 친구가 없어요.</p>
                  <Link href="/friends/import" className="btn btn-kakao mt-3">
                    카톡 친구 불러오기
                  </Link>
                </>
              ) : query.trim() ? (
                "찾는 사람이 없어요."
              ) : group ? (
                onlyLoose ? "모두 소그룹에 들어 있어요." : "아직 아무도 없어요. 위의 ‘사람 넣기’를 눌러 주세요."
              ) : (
                "모두 그룹에 들어 있어요."
              )}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
