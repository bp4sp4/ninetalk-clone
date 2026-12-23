import { Suspense } from "react";
import { PageHeader, PanelSkeleton } from "@/components/page-header";
import { findNow, findResult } from "@/lib/auto/find";
import { localDate } from "@/lib/auto/schedule";
import { getFriends } from "@/lib/data";
import { quickChecks } from "@/lib/leads";
import { freshLeads, leadsProblem, linkSure } from "@/lib/office-leads";
import { currentSnapshot, messagedToday } from "@/lib/students";
import { NoLeads } from "./no-leads";
import { OfficeView } from "./office-view";

async function OfficePanel() {
  const friends = await getFriends(); // also makes this render per request
  const list = await freshLeads();
  if (!list) return <NoLeads reason={leadsProblem()} />;
  const names = friends.map((friend) => friend.name);
  const matches = linkSure(list, names);
  const friendOf = new Map(friends.map((friend) => [friend.name, friend]));
  const messaged = messagedToday().names;
  const received = new Date(list.fetchedAt);
  const today = localDate(new Date());
  return (
    <OfficeView
      people={list.people.map((lead, index) => {
        const match = matches[index];
        const friend = match.state === "linked" ? friendOf.get(match.kakaoName) : undefined;
        return { ...lead, key: lead.rows[0].id, match, friendId: friend?.id ?? null, auto: match.state === "linked" && match.auto === true, busy: (friend && messaged.get(friend.name)) ?? null };
      })}
      checks={quickChecks(list.people, matches, names).map(({ index, ...check }) => ({ ...check, key: list.people[index].rows[0].id }))}
      friendNames={[...new Set(names)]}
      received={`${localDate(received) === today ? "" : `${received.getMonth() + 1}/${received.getDate()} `}${received.toLocaleTimeString("ko-KR", { hour: "numeric", minute: "2-digit" })}`}
      problem={leadsProblem()}
      finding={findNow()}
      result={findResult()}
      today={today}
      writePage={currentSnapshot() ? "/students" : "/compose"}
    />
  );
}

export default function OfficePage() {
  return (
    <>
      <PageHeader title="오피스" description="오피스의 ‘내 담당’을 카톡 친구와 이어서, 골라서 바로 카톡을 보내요." />
      <Suspense fallback={<PanelSkeleton />}>
        <OfficePanel />
      </Suspense>
    </>
  );
}
