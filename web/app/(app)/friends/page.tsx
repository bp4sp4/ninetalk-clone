import { Suspense } from "react";
import { PageHeader, PanelSkeleton } from "@/components/page-header";
import { askedNow } from "@/lib/auto/control";
import { getFriendWatch } from "@/lib/auto/friends";
import { localDate, localMinute } from "@/lib/auto/schedule";
import { getFriends, getGroups } from "@/lib/data";
import { currentSnapshot } from "@/lib/students";
import { FriendsManager } from "./friends-manager";

/** "오늘 14:20", "12월 20일 09:05" */
function when(at: number) {
  const [date, time] = localMinute(new Date(at)).split(" ");
  return date === localDate(new Date()) ? `오늘 ${time}` : `${Number(date.slice(5, 7))}월 ${Number(date.slice(8))}일 ${time}`;
}

async function FriendsPanel() {
  const [friends, groups] = await Promise.all([getFriends(), getGroups()]);
  const watch = getFriendWatch();
  const registered = new Set(friends.map((friend) => friend.name));
  // Only the app can tell that nobody uses the PC, which looking for new friends takes.
  const shown =
    process.env.NINETALK_AUTO === "1"
      ? {
          on: watch.on,
          groupId: watch.groupId,
          ready: watch.ready,
          asked: askedNow() > 0,
          checked: watch.checkedAt === null ? null : when(watch.checkedAt),
          note: watch.note,
          added: watch.added.map(({ name, at }) => ({ name, when: when(at) })),
          doubtful: watch.doubtful.filter((name) => !registered.has(name)),
        }
      : null;
  return <FriendsManager friends={friends} groups={groups} watch={shown} writePage={currentSnapshot() ? "/students" : "/compose"} />;
}

export default function FriendsPage() {
  return (
    <Suspense
      fallback={
        <>
          <PageHeader title="카톡 친구" />
          <PanelSkeleton />
        </>
      }
    >
      <FriendsPanel />
    </Suspense>
  );
}
