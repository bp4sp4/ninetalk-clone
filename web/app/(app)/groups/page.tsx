import { Suspense } from "react";
import { PageHeader, PanelSkeleton } from "@/components/page-header";
import { isActive } from "@/lib/auto/rules";
import { localDate } from "@/lib/auto/schedule";
import { getFriends, getGroups, getLastSent } from "@/lib/data";
import { currentSnapshot, studentLinks } from "@/lib/students";
import { GroupsManager } from "./groups-manager";

async function GroupsPanel() {
  const [groups, friends, lastSent] = await Promise.all([getGroups(), getFriends(), getLastSent()]);
  const snapshot = currentSnapshot();
  const active = new Set(snapshot?.courses.filter(isActive).map((course) => course.studentId));
  const studentNames = [...studentLinks()].filter(([id]) => active.has(id)).map(([, name]) => name);
  return <GroupsManager groups={groups} friends={friends} lastSent={lastSent} studentNames={studentNames} writePage={snapshot ? "/students" : "/compose"} today={localDate(new Date())} />;
}

export default function GroupsPage() {
  return (
    <>
      <PageHeader title="가망·그룹" description="카톡 친구를 그룹으로 묶어 두고, 그룹 전체에게 한 번에 보내세요." />
      <Suspense fallback={<PanelSkeleton />}>
        <GroupsPanel />
      </Suspense>
    </>
  );
}
