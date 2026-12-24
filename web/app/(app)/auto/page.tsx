import { connection } from "next/server";
import { Suspense } from "react";
import { PageHeader, PanelSkeleton } from "@/components/page-header";
import { comingRuns, dailyLimit, getRules, getSender, recentRuns } from "@/lib/auto/store";
import { requireUser } from "@/lib/auth";
import { isActive } from "@/lib/auto/rules";
import { allCareStudents, currentSnapshot, studentLinks } from "@/lib/students";
import { AutoView } from "./auto-view";

async function AutoPanel() {
  await connection();
  await requireUser();
  const rules = getRules();
  const snapshot = currentSnapshot();
  const links = studentLinks();
  const active = snapshot?.courses.filter(isActive) ?? [];
  return (
    <AutoView
      // The folder of a file on this PC is only its key here; the name is what the user knows.
      rules={rules.map(({ files, ...rule }) => ({ ...rule, files: files.map((file) => ({ key: file.path, name: file.file_name, size: file.size })) }))}
      runs={recentRuns()}
      limit={dailyLimit()}
      allCareCount={allCareStudents(active).size}
      unlinkedCount={new Set(active.map((course) => course.studentId).filter((id) => !links.has(id))).size}
      coming={snapshot ? comingRuns(snapshot, new Date()) : []}
      sender={getSender(snapshot?.manager ?? "")}
      // With a notice on, the banner above says what is wrong.
      problem={snapshot || rules.some((rule) => rule.enabledAt !== null) ? "" : "담당 학생을 아직 불러오지 못했습니다"}
    />
  );
}

export default function AutoPage() {
  return (
    <>
      <PageHeader title="자동발송" description="정한 날 정한 시간에 내 담당 학생에게 카톡을 보냅니다. 이 PC와 카카오톡이 켜져 있어야 합니다." />
      <Suspense fallback={<PanelSkeleton />}>
        <AutoPanel />
      </Suspense>
    </>
  );
}
