"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useMemo, useState } from "react";
import { useConfirm } from "@/components/confirm-sheet";
import { FilterMenu } from "@/components/filter-menu";
import { PickedOutside } from "@/components/picked-outside";
import { NoticeBar } from "@/components/notice-bar";
import { PageHeader } from "@/components/page-header";
import { useAction } from "@/components/use-action";
import { addToGroup, deleteFriends, setFriendsSenderType, updateFriend } from "@/lib/actions";
import type { Friend, Group, SenderType } from "@/lib/data";
import { innermost } from "@/lib/groups";
import { putPick, useSent } from "@/lib/pick";
import { AddFriends, wayOf, type Way } from "./add-friends";
import type { Watch } from "./new-friends";

const PAGE_SIZE = 200;
/** In the group filter: in no group at all. */
const NO_GROUP = 0;
const SENDER_LABEL: Record<SenderType, string> = { Honorific: "존댓말", TalkDown: "반말" };

/** The friends to write to, and apart from them (?add=…) the ways to add new ones. */
export function FriendsManager({ friends, groups, watch, writePage }: { friends: Friend[]; groups: Group[]; /** null: not in the desktop app. */ watch: Watch | null; writePage: "/students" | "/compose" }) {
  const { pending, notice, setNotice, run } = useAction();
  const { ask, sheet } = useConfirm();
  const router = useRouter();
  /** 존댓말 and 반말 matter only to the plain writing page: 학생 카톡 sends one text to everybody. */
  const speech = writePage === "/compose";

  const asked = useSearchParams().get("add");
  const adding = asked !== null;
  const way = wayOf(asked, watch !== null);
  /** Names put in since "새 친구 추가" was opened, also those that were here already: to be written to right there. */
  const [recent, setRecent] = useState<string[]>([]);
  const [wasAdding, setWasAdding] = useState(adding);
  if (adding !== wasAdding) {
    setWasAdding(adding);
    if (adding) setRecent([]);
  }
  const open = (next: Way) => {
    setNotice(null);
    window.history.pushState(null, "", `/friends?add=${next}`);
    window.scrollTo(0, 0);
  };

  const [query, setQuery] = useState("");
  const [groupIds, setGroupIds] = useState<number[]>([]);
  const [senderFilter, setSenderFilter] = useState<"all" | SenderType>("all");
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [visible, setVisible] = useState(PAGE_SIZE);
  const [editing, setEditing] = useState<{ id: number; name: string } | null>(null);
  /**
   * Names just added: ticked (with any already ticked) once all of them are in the list, so a message can be
   * written to them right away. Forgotten as soon as ticks are changed by hand.
   */
  const [added, setAdded] = useState<string[] | null>(null);
  if (added) {
    const names = new Set(added);
    const found = friends.filter((friend) => names.has(friend.name));
    if (new Set(found.map((friend) => friend.name)).size === names.size) {
      setAdded(null);
      setSelected((current) => new Set([...current, ...found.map((friend) => friend.id)]));
    }
  }
  const names = useMemo(() => [...friends].sort((a, b) => b.id - a.id).map((friend) => friend.name), [friends]);
  const justAdded = useMemo(() => {
    const wanted = new Set(recent);
    return friends.filter((friend) => wanted.has(friend.name));
  }, [friends, recent]);
  useSent(() => {
    setSelected(new Set());
    setRecent([]);
  });

  const groupNames = useMemo(() => new Map(groups.map((group) => [group.id, group.label])), [groups]);

  // One that was deleted meanwhile does not filter.
  const chosenGroups = useMemo(() => groupIds.filter((id) => id === NO_GROUP || groupNames.has(id)), [groupIds, groupNames]);
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return friends.filter((friend) => {
      if (q && !friend.name.toLowerCase().includes(q) && !friend.memo.toLowerCase().includes(q)) return false;
      if (speech && senderFilter !== "all" && friend.senderType !== senderFilter) return false;
      return chosenGroups.length === 0 || chosenGroups.some((id) => (id === NO_GROUP ? friend.groupIds.length === 0 : friend.groupIds.includes(id)));
    });
  }, [friends, query, chosenGroups, speech, senderFilter]);

  const selectedIds = [...selected].filter((id) => friends.some((friend) => friend.id === id));
  const inList = new Set(filtered.map((friend) => friend.id));
  const outside = friends.filter((friend) => selected.has(friend.id) && !inList.has(friend.id));
  const allFilteredSelected = filtered.length > 0 && filtered.every((friend) => selected.has(friend.id));
  const duplicateNames = friends.filter((friend) => friend.duplicateCount > 1).length;

  const toggle = (id: number) => {
    setAdded(null);
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const setTicked = (ids: number[], on: boolean) => {
    setAdded(null);
    setSelected((current) => {
      const next = new Set(current);
      ids.forEach((id) => (on ? next.add(id) : next.delete(id)));
      return next;
    });
  };

  const toggleAll = () =>
    setTicked(filtered.map((friend) => friend.id), !allFilteredSelected);

  const write = (people: Friend[], title: string) => {
    putPick({ groupId: null, title, friends: people.map(({ id, name }) => ({ id, name })) });
    router.push(writePage);
  };

  const saveName = () => {
    if (!editing) return;
    const { id, name } = editing;
    run(() => updateFriend(id, { name }), () => setEditing(null));
  };

  const doubtful = watch?.on ? watch.doubtful.length : 0;

  return (
    <>
      {sheet}
      <div hidden={!adding}>
        <PageHeader title="새 친구 추가" description="카카오톡에 있는 친구를 한평생톡에 넣어요." />
        <AddFriends
          way={way}
          onWay={(next) => window.history.replaceState(null, "", `/friends?add=${next}`)}
          names={names}
          groups={groups}
          watch={watch}
          speech={speech}
          onAdded={(added) => {
            setAdded((current) => [...(current ?? []), ...added]);
            setRecent((current) => [...current, ...added]);
          }}
        />
        {justAdded.length > 0 && (
          <div className="sticky bottom-4 z-10 mt-5 rounded-3xl bg-surface p-5 shadow-lg" role="group" aria-label="바로 카톡을 쓸 친구">
            <p className="text-[15px] font-bold">이 친구에게 바로 카톡을 쓸 수 있어요</p>
            <div className="mt-2 flex max-h-28 flex-wrap gap-1.5 overflow-y-auto">
              {justAdded.map(({ id, name }) => (
                <button key={id} type="button" className="chip" aria-label={`${name} 빼기`} onClick={() => setRecent((current) => current.filter((one) => one !== name))}>
                  {name} <span className="ml-1.5 text-muted">×</span>
                </button>
              ))}
            </div>
            <button type="button" className="btn btn-primary mt-3 w-full" onClick={() => write(justAdded, "고른 친구")}>
              {justAdded.length}명에게 카톡 쓰기
            </button>
          </div>
        )}
      </div>

      <div className="space-y-5" hidden={adding}>
        <PageHeader title="카톡 친구" description="한평생톡에서 카톡을 보낼 수 있는 친구예요.">
          <button type="button" className="btn btn-primary" onClick={() => open("find")}>
            + 새 친구 추가
          </button>
        </PageHeader>
        <NoticeBar notice={notice} onClose={() => setNotice(null)} />

        {(watch?.asked || doubtful > 0) && (
          <button type="button" className="card flex w-full items-center gap-3 px-5 py-3.5 text-left text-[15px] hover:bg-fill" onClick={() => open("new")}>
            <span className="flex-1">{watch?.asked ? "카톡에 새로 생긴 친구를 찾고 있어요." : `새 친구인지 확인할 이름이 ${doubtful}개 있어요.`}</span>
            <span className="font-medium text-accent">보기</span>
          </button>
        )}

        <section className="card">
          <div className="flex flex-wrap items-center gap-2 border-b border-border p-4">
            <input
              className="input max-w-xs"
              placeholder="이름·메모 검색"
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
                setVisible(PAGE_SIZE);
              }}
            />
            {groups.length > 0 && (
              <FilterMenu
                label="그룹"
                options={[...groups.map((group) => ({ value: group.id, label: `${group.label} (${group.memberCount}명)` })), { value: NO_GROUP, label: "그룹 없음" }]}
                value={chosenGroups}
                onChange={(next) => {
                  setGroupIds(next);
                  setVisible(PAGE_SIZE);
                }}
              />
            )}
            {speech && (
              <select className="input w-auto" aria-label="말투" value={senderFilter} onChange={(event) => setSenderFilter(event.target.value as "all" | SenderType)}>
                <option value="all">모든 말투</option>
                <option value="Honorific">존댓말</option>
                <option value="TalkDown">반말</option>
              </select>
            )}
            <span className="ml-auto text-sm text-muted">
              {filtered.length < friends.length ? `${friends.length}명 중 ${filtered.length}명` : `${friends.length}명`}
              {duplicateNames > 0 && <span className="ml-2 text-warn">같은 이름 {duplicateNames}명</span>}
            </span>
          </div>

          {selectedIds.length > 0 && (
            <div className="flex flex-wrap items-center gap-2 border-b border-border bg-fill px-4 py-3 text-sm">
              <span className="font-medium">{selectedIds.length}명 선택</span>
              <button type="button" className="text-muted underline-offset-2 hover:underline" onClick={() => setSelected(new Set())}>
                선택 해제
              </button>
              <button type="button" className="btn btn-primary" disabled={pending} onClick={() => write(friends.filter((friend) => selected.has(friend.id)), "고른 친구")}>
                {selectedIds.length}명에게 카톡 쓰기
              </button>
              {speech && (
                <>
                  <button type="button" className="btn" disabled={pending} onClick={() => run(() => setFriendsSenderType(selectedIds, "Honorific"))}>
                    존댓말로
                  </button>
                  <button type="button" className="btn" disabled={pending} onClick={() => run(() => setFriendsSenderType(selectedIds, "TalkDown"))}>
                    반말로
                  </button>
                </>
              )}
              {groups.length > 0 && (
                <select
                  className="input w-auto"
                  value=""
                  disabled={pending}
                  onChange={(event) => {
                    const groupId = Number(event.target.value);
                    if (groupId) run(() => addToGroup(groupId, selectedIds));
                  }}
                >
                  <option value="">그룹에 넣기…</option>
                  {groups.map((group) => (
                    <option key={group.id} value={group.id}>
                      {group.label}
                    </option>
                  ))}
                </select>
              )}
              <button
                type="button"
                className="btn ml-auto text-danger"
                disabled={pending}
                onClick={async () => {
                  if (await ask({ title: `카톡 친구 ${selectedIds.length}명을 삭제할까요?`, body: "한평생톡에서만 없어지고 카카오톡 친구는 그대로예요. 그룹에서도 빠지고 메모도 없어져요.", yes: "삭제" }))
                    run(() => deleteFriends(selectedIds), () => setSelected(new Set()));
                }}
              >
                삭제
              </button>
            </div>
          )}

          <div className="px-4">
            <PickedOutside people={outside} onRemove={(ids) => setTicked(ids, false)} />
          </div>

          {friends.length === 0 ? (
            <div className="px-5 py-14 text-center text-[15px] text-muted">
              <p>아직 친구가 없어요. 처음에는 카톡 친구를 한 번에 불러오세요.</p>
              <Link href="/friends/import" className="btn btn-kakao mt-3">
                카톡 친구 불러오기
              </Link>
            </div>
          ) : filtered.length === 0 ? (
            <p className="px-5 py-14 text-center text-[15px] text-muted">
              여기에 맞는 친구가 없어요. 카톡에 새로 추가한 친구라면{" "}
              <button type="button" className="font-medium text-accent" onClick={() => open("find")}>
                새 친구 추가
              </button>
              에서 넣어 주세요.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="text-left text-xs text-muted">
                  <tr className="border-b border-border">
                    <th className="w-10 px-4 py-2">
                      <input type="checkbox" className="check" checked={allFilteredSelected} onChange={toggleAll} aria-label="전체 선택" />
                    </th>
                    <th className="px-2 py-2">이름</th>
                    {speech && <th className="px-2 py-2">말투</th>}
                    <th className="px-2 py-2">그룹</th>
                    <th className="px-4 py-2" />
                  </tr>
                </thead>
                <tbody>
                  {filtered.slice(0, visible).map((friend) => (
                    <tr key={friend.id} className="border-b border-border/60 last:border-0 hover:bg-fill">
                      <td className="px-4 py-2">
                        <input
                          type="checkbox"
                          id={`friend-${friend.id}`}
                          className="check"
                          checked={selected.has(friend.id)}
                          onChange={() => toggle(friend.id)}
                          aria-label={`${friend.name} 선택`}
                        />
                      </td>
                      <td className="px-2 py-2">
                        {editing?.id === friend.id ? (
                          <form
                            className="flex gap-1"
                            onSubmit={(event) => {
                              event.preventDefault();
                              saveName();
                            }}
                          >
                            <input
                              className="input py-1"
                              value={editing.name}
                              autoFocus
                              maxLength={50}
                              onChange={(event) => setEditing({ id: friend.id, name: event.target.value })}
                              onKeyDown={(event) => event.key === "Escape" && setEditing(null)}
                            />
                            <button type="submit" className="btn py-1" disabled={pending}>
                              저장
                            </button>
                          </form>
                        ) : (
                          <label htmlFor={`friend-${friend.id}`} className="block cursor-pointer text-[15px] break-words">
                            {friend.name}
                            {friend.duplicateCount > 1 && (
                              <span className="ml-2 rounded bg-amber-100 px-1.5 py-0.5 text-[11px] text-amber-800">
                                같은 이름 {friend.duplicateCount}명
                              </span>
                            )}
                          </label>
                        )}
                      </td>
                      {speech && <td className="px-2 py-2">
                        <button
                          type="button"
                          disabled={pending}
                          onClick={() =>
                            run(() => updateFriend(friend.id, { senderType: friend.senderType === "Honorific" ? "TalkDown" : "Honorific" }))
                          }
                          className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${
                            friend.senderType === "Honorific" ? "bg-accent-soft text-accent" : "bg-warn-soft text-warn"
                          }`}
                          title="눌러서 말투 바꾸기"
                        >
                          {SENDER_LABEL[friend.senderType]}
                        </button>
                      </td>}
                      <td className="px-2 py-2">
                        <div className="flex flex-wrap gap-1">
                          {innermost(friend.groupIds, groups).map((groupId) => (
                            <span key={groupId} className="rounded bg-fill px-1.5 py-0.5 text-xs">
                              {groupNames.get(groupId)}
                            </span>
                          ))}
                        </div>
                      </td>
                      <td className="px-4 py-2 text-right whitespace-nowrap">
                        <button type="button" className="text-sm text-muted underline-offset-2 hover:underline" aria-label={`${friend.name} 이름 수정`} onClick={() => setEditing({ id: friend.id, name: friend.name })}>
                          이름 수정
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {filtered.length > visible && (
                <div className="p-4 text-center">
                  <button type="button" className="btn" onClick={() => setVisible((count) => count + PAGE_SIZE)}>
                    {filtered.length - visible}명 더 보기
                  </button>
                </div>
              )}
            </div>
          )}
        </section>
      </div>
    </>
  );
}
