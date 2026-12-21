import { Suspense } from "react";
import { PageHeader, PanelSkeleton } from "@/components/page-header";
import { getJobs } from "@/lib/data";
import { currentSnapshot } from "@/lib/students";
import { JobsList } from "./jobs-list";

async function JobsPanel() {
  const jobs = await getJobs();
  return <JobsList jobs={jobs} writePage={currentSnapshot() ? "/students" : "/compose"} />;
}

export default function JobsPage() {
  return (
    <>
      <PageHeader title="발송 내역" description="만든 발송 요청과 진행 상태입니다. 누구에게 무엇을 보냈는지 보고, 다시 보낼 수도 있습니다." />
      <Suspense fallback={<PanelSkeleton />}>
        <JobsPanel />
      </Suspense>
    </>
  );
}
