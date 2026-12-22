export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs" || process.env.NEXT_PHASE === "phase-production-build") return;
  const { startAutoRunner } = await import("./lib/auto/runner");
  startAutoRunner();
  const { startFriendWatcher } = await import("./lib/auto/friends");
  startFriendWatcher();
}
