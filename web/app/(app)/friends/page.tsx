import Link from "next/link";
import { Suspense } from "react";
import { PageHeader, PanelSkeleton } from "@/components/page-header";
import { askedNow } from "@/lib/auto/control";
import { getFriendWatch } from "@/lib/auto/friends";
import { localDate, localMinute } from "@/lib/auto/schedule";
import { getFriends, getGroups } from "@/lib/data";
import { currentSnapshot } from "@/lib/students";
import { FriendsManager } from "./friends-manager";
import { NewFriendsCard } from "./new-friends-card";

/** "오늘 14:20", "12월 20일 09:05" */
function when(at: number) {
  const [date, time] = localMinute(new Date(at)).split(" ");
  return date === localDate(new Date()) ? `오늘 ${time}` : `${Number(date.slice(5, 7))}월 ${Number(date.slice(8))}일 ${time}`;
}

async function FriendsPanel() {
  const [friends, groups] = await Promise.all([getFriends(), getGroups()]);
  const watch = getFriendWatch();
  const registered = new Set(friends.map((friend) => friend.name));
  return (
    <div className="space-y-5">
      {/* Only the app can tell that nobody uses the PC, which it takes. */}
      {process.env.NINETALK_AUTO === "1" && (
        <NewFriendsCard
          on={watch.on}
          groupId={watch.groupId}
          groups={groups}
          ready={watch.ready}
          asked={askedNow() > 0}
          checked={watch.checkedAt === null ? null : when(watch.checkedAt)}
          note={watch.note}
          added={watch.added.map(({ name, at }) => ({ name, when: when(at) }))}
          doubtful={watch.doubtful.filter((name) => !registered.has(name))}
        />
      )}
      <FriendsManager friends={friends} groups={groups} writePage={currentSnapshot() ? "/students" : "/compose"} />
    </div>
  );
}

export default function FriendsPage() {
  return (
    <>
      <PageHeader
        title="친구 관리"
        description="카카오톡에 표시되는 이름 그대로 등록하세요. 말투(존댓말/반말)에 따라 다른 문구가 나갑니다."
      >
        <Link href="/friends/import" className="btn btn-kakao">
          카카오톡에서 불러오기
        </Link>
      </PageHeader>
      <Suspense fallback={<PanelSkeleton />}>
        <FriendsPanel />
      </Suspense>
    </>
  );
}
