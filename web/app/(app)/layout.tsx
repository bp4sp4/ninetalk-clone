import { connection } from "next/server";
import { Suspense } from "react";
import { AutoBanner } from "@/components/auto-banner";
import { BackButton } from "@/components/back-button";
import { DaemonStatus } from "@/components/daemon-status";
import { NavLinks } from "@/components/nav-links";
import { OfficeLink } from "@/components/office-link";
import { UpdateBanner } from "@/components/update-banner";
import { WhatsNew } from "@/components/whats-new";
import { requireUser } from "@/lib/auth";
import { CHANGELOG, changesSince } from "@/lib/changelog";
import { getSetting, setSetting } from "@/lib/db";
import { localMode } from "@/lib/local-mode";
import { getFriends } from "@/lib/data";

async function UserBadge() {
  const user = await requireUser();
  return (
    <div className="flex items-center gap-2">
      {user.profileImage ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={user.profileImage} alt="" className="h-8 w-8 rounded-full object-cover" />
      ) : (
        <div className="flex h-8 w-8 items-center justify-center rounded-full bg-kakao text-sm font-bold text-kakao-ink">
          {user.nickname.slice(0, 1)}
        </div>
      )}
      <span className="truncate text-sm font-medium">{user.nickname}</span>
    </div>
  );
}

// The desktop app has no login (local mode), so there is nothing to log out of.
async function LogoutButton() {
  await connection();
  if (localMode()) return null;
  return (
    <form action="/auth/logout" method="post">
      <button type="submit" className="text-xs text-muted hover:text-foreground">
        로그아웃
      </button>
    </form>
  );
}

/** The version, what is new in it (once, after an update) and the list of all updates. */
async function Version() {
  await connection();
  await requireUser();
  const current = process.env.NINETALK_APP_VERSION ?? ""; // desktop/main.js
  if (!localMode() || !current) return <WhatsNew version="" news={[]} all={CHANGELOG} />;
  const seen = getSetting("seen_version");
  if (seen === current) return <WhatsNew version={current} news={[]} all={CHANGELOG} />;
  // Nothing is new to somebody who starts with this version: they have no friends yet.
  const news = seen === null && (await getFriends()).length === 0 ? [] : changesSince(seen, current);
  if (news.length === 0) setSetting("seen_version", current);
  return <WhatsNew version={current} news={news} all={CHANGELOG} />;
}

export default function AppLayout({ children }: LayoutProps<"/">) {
  return (
    <div className="min-h-screen md:flex">
      <aside className="bg-surface p-4 md:sticky md:top-0 md:flex md:h-screen md:w-52 md:shrink-0 md:flex-col md:gap-6">
        <div className="mb-3 flex items-center justify-between md:mb-0 md:block">
          <p className="px-3.5 text-xl font-bold md:pt-2">한평생톡</p>
        </div>
        <NavLinks />
        <div className="mt-3 space-y-3 md:mt-auto">
          <DaemonStatus />
          <div className="flex items-center justify-between gap-2">
            <Suspense fallback={<div className="h-8 w-24 animate-pulse rounded bg-black/5" />}>
              <UserBadge />
            </Suspense>
            <Suspense>
              <LogoutButton />
            </Suspense>
          </div>
          <Suspense>
            <Version />
          </Suspense>
        </div>
      </aside>
      <main className="min-w-0 flex-1 px-4 py-6 md:px-7">
        <AutoBanner />
        <UpdateBanner />
        <BackButton />
        <OfficeLink />
        {children}
      </main>
    </div>
  );
}
