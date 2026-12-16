import "server-only";
import { db, getSetting } from "../db";
import { currentSnapshot, loadProblem, snapshotProblem } from "../students";
import { addDays } from "./rules";
import { localDate, LOOK_BACK_DAYS } from "./schedule";
import { getRules, leftSomeoneOut, recentRuns, runsWith, type Run } from "./store";

/** False when it is already going out or over. */
export const cancelRun = (id: number) =>
  db.prepare("UPDATE auto_runs SET status = 'canceled', note = '직접 취소했습니다.' WHERE id = ? AND status IN ('planned', 'held')").run(id).changes === 1;

export type AutoStatus = { upcoming: Run[]; attention: Run[]; problem: string };

/** For the banner on every page. */
export function autoStatus(): AutoStatus {
  const today = localDate(new Date());
  const snapshot = currentSnapshot();
  const on = getRules().some((rule) => rule.enabledAt !== null);
  return {
    upcoming: [...runsWith("sending"), ...runsWith("planned")],
    // As far back as missed days are looked for: the PC may have been off over a long holiday.
    attention: recentRuns(60).filter(
      (run) => run.date >= addDays(today, -LOOK_BACK_DAYS) && (["held", "missed", "failed"].includes(run.status) || (["done", "empty"].includes(run.status) && leftSomeoneOut(run.note))),
    ),
    problem: !on ? (getSetting("auto_off_reason") ?? "") : snapshot ? snapshotProblem(snapshot) : loadProblem() || "학생 정보를 아직 불러오지 못했습니다",
  };
}
