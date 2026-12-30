import { Suspense } from "react";
import { PageHeader, PanelSkeleton } from "@/components/page-header";
import { commonValues } from "@/lib/auto/rules";
import { getSender } from "@/lib/auto/store";
import { getFriends, getGroups } from "@/lib/data";
import { officeTexts, storedLeads, vias } from "@/lib/office-leads";
import { currentSnapshot } from "@/lib/students";
import { Composer } from "./composer";

async function ComposerPanel() {
  const [groups, friends] = await Promise.all([getGroups(), getFriends()]);
  const texts = await officeTexts();
  return <Composer groups={groups} friends={friends} officeTexts={texts} vias={vias()} common={commonValues(getSender(currentSnapshot()?.manager ?? storedLeads()?.userName ?? ""))} />;
}

export default function ComposePage() {
  return (
    <>
      <PageHeader title="메시지 작성" description="받는 사람을 고르고 문구를 쓰면, 사람마다 이름과 말투가 바뀐 메시지가 준비됩니다." />
      <Suspense fallback={<PanelSkeleton />}>
        <ComposerPanel />
      </Suspense>
    </>
  );
}
