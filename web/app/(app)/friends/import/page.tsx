import { Suspense } from "react";
import { PageHeader, PanelSkeleton } from "@/components/page-header";
import { getFriends, getGroups } from "@/lib/data";
import { currentSnapshot, freshPayers } from "@/lib/students";
import { KakaoImport } from "./kakao-import";

async function ImportPanel() {
  const [friends, groups] = await Promise.all([getFriends(), getGroups()]);
  const paid = await freshPayers();
  return <KakaoImport existingNames={[...new Set(friends.map((friend) => friend.name))]} groups={groups} paid={paid} speech={!currentSnapshot()} />;
}

export default function FriendImportPage() {
  return (
    <>
      <PageHeader
        title="카톡 친구 불러오기"
        description="카카오톡 친구 목록을 읽어 온 뒤, 고른 친구만 한 번에 넣어요."
      />
      <Suspense fallback={<PanelSkeleton />}>
        <ImportPanel />
      </Suspense>
    </>
  );
}
