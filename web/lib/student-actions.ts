"use server";

import { refresh } from "next/cache";
import { requireUser } from "./auth";
import type { ActionResult } from "./actions";
import { db, transaction } from "./db";
import { addJobFiles, filesOf, insertJob, storeFiles } from "./jobs";
import { forgetEmptyRuns, getSender } from "./auto/store";
import { CARE_END, CARE_START, isActive, mayStillGet } from "./auto/rules";
import { localDate } from "./auto/schedule";
import { MAX_MESSAGE, MESSAGE_BREAK, messagesProblem, splitMessages } from "./message";
import { isCalled } from "./payers";
import { SPEED_PRESETS } from "./send-speed";
import { fetchDraft, OfficeError, WISHES, type Wish } from "./office";
import { currentSnapshot, doubtsNow, refreshSnapshot, studentLinks } from "./students";
import { isReason, personalPart, type Reason } from "./today";

export async function reloadStudents(): Promise<ActionResult> {
  await requireUser();
  try {
    await refreshSnapshot();
    return { ok: true, message: "학생 정보를 새로 불러왔습니다." };
  } catch (error) {
    if (error instanceof OfficeError) return { ok: false, error: error.message };
    throw error;
  } finally {
    refresh();
  }
}

const isStudent = (id: unknown): id is number => Number.isInteger(id) && (currentSnapshot()?.courses.some((course) => course.studentId === id) ?? false);

/** Ties students to KakaoTalk friends by name; an empty name removes the tie. One that cannot be tied keeps what it had. */
export async function linkStudents(links: { studentId: number; kakaoName: string }[]): Promise<ActionResult> {
  await requireUser();
  if (!Array.isArray(links) || links.length > 5000 || !links.every((link) => isStudent(link?.studentId) && typeof link.kakaoName === "string")) {
    return { ok: false, error: "학생 정보가 바뀌었습니다. 새로 불러온 뒤 다시 해 주세요." };
  }
  if (links.some((link) => link.kakaoName.trim().length > 50)) return { ok: false, error: "카톡 이름은 50자까지입니다." };
  const taken: string[] = [];
  const courses = currentSnapshot()?.courses ?? [];
  const today = localDate(new Date());
  transaction(() => {
    for (const { studentId, kakaoName } of links) {
      const name = kakaoName.trim();
      // Two students on one friend: that friend would get the other one's notices.
      const other = name ? (db.prepare("SELECT student_id FROM student_links WHERE kakao_name = ? AND student_id != ?").get(name, studentId) as { student_id: number } | undefined) : undefined;
      const holder = other && courses.find((course) => course.studentId === other.student_id && mayStillGet(course, today));
      if (holder) {
        taken.push(`‘${name}’은(는) 이미 ${holder.name}(${holder.loginId}) 학생과 연결되어 있습니다.${isActive(holder) ? "" : ` 그 학생은 ${holder.statusName} 상태이고, 종강일이 지나면 바꿀 수 있습니다.`}`);
        continue;
      }
      // Somebody who left, canceled or finished would hold the name for ever.
      if (other) db.prepare("DELETE FROM student_links WHERE student_id = ?").run(other.student_id);
      db.prepare("DELETE FROM student_links WHERE student_id = ?").run(studentId);
      if (name) db.prepare("INSERT INTO student_links (student_id, kakao_name) VALUES (?, ?)").run(studentId, name);
    }
    forgetEmptyRuns();
  });
  refresh();
  const done = links.length - taken.length;
  if (taken.length > 0) {
    const who = taken[0] + (taken.length > 1 ? ` 이런 학생이 ${taken.length - 1}명 더 있습니다.` : "");
    return { ok: false, error: done > 0 ? `${done}명은 연결했습니다. ${who}` : who };
  }
  return { ok: true, message: links.length > 1 ? `${done}명을 카톡 친구와 연결했습니다.` : undefined };
}

export async function setAutoOff(studentId: number, off: boolean): Promise<ActionResult> {
  await requireUser();
  if (!isStudent(studentId)) return { ok: false, error: "학생을 찾을 수 없습니다." };
  if (off) db.prepare("INSERT INTO student_auto_off (student_id) VALUES (?) ON CONFLICT DO NOTHING").run(studentId);
  else db.prepare("DELETE FROM student_auto_off WHERE student_id = ?").run(studentId);
  forgetEmptyRuns();
  refresh();
  return { ok: true };
}

/** Decides who gets the 올케어반 parts of a text. */
export async function setAllCare(studentIds: number[], on: boolean): Promise<ActionResult> {
  await requireUser();
  if (!Array.isArray(studentIds) || studentIds.length === 0 || !studentIds.every(isStudent)) return { ok: false, error: "학생을 찾을 수 없습니다." };
  const change = db.prepare(on ? "INSERT INTO student_all_care (student_id) VALUES (?) ON CONFLICT DO NOTHING" : "DELETE FROM student_all_care WHERE student_id = ?");
  transaction(() => studentIds.forEach((id) => change.run(id)));
  refresh();
  return { ok: true, message: studentIds.length > 1 ? `${studentIds.length}명을 올케어반${on ? "으로 표시" : "에서 해제"}했습니다.` : undefined };
}

/** Has the office's AI write or change the text on the page. A person reads it and sends it. */
export async function draftText(reason: Reason, wish: Wish, current: string): Promise<{ ok: true; text: string } | { ok: false; error: string }> {
  await requireUser();
  if (!isReason(reason) || !WISHES.includes(wish) || typeof current !== "string") return { ok: false, error: "요청이 올바르지 않습니다." };
  let text = "";
  if (wish !== "new") {
    const snapshot = currentSnapshot();
    const { phone } = getSender("");
    text = (phone ? current.replaceAll(phone, "{담당자번호}") : current).trim();
    if (!text) return { ok: false, error: "고칠 문구가 없습니다. 문구를 먼저 적어 주세요." };
    if (text.length > MAX_MESSAGE) return { ok: false, error: `문구가 ${MAX_MESSAGE}자를 넘습니다.` };
    // The AI could drop the marks and keep what stands between them: then everybody would get it.
    if (text.includes(CARE_START) || text.includes(CARE_END)) return { ok: false, error: "올케어반만 받는 부분이 있는 문구는 AI로 고칠 수 없습니다. 직접 고쳐 주세요." };
    const names = [...(snapshot?.courses ?? []).flatMap((course) => [course.name, course.loginId]), ...studentLinks().values()];
    const personal = personalPart(text, names);
    if (personal) return { ok: false, error: `문구에 학생 정보(${personal})가 적혀 있어 AI에 보내지 않았습니다. 이름은 {이름}으로 바꾸고, 전화번호나 아이디는 지운 뒤 다시 눌러 주세요.` };
  }
  try {
    return { ok: true, text: await fetchDraft(reason, wish, text) };
  } catch (error) {
    if (error instanceof OfficeError) return { ok: false, error: error.message };
    throw error;
  }
}

/**
 * A job with each person's own text (one message or several, lib/message.ts), as shown and edited on the page. What it
 * says is up to the staff: they looked it over before. studentId below zero: a registered friend (its id) who is not a
 * student. A student without a KakaoTalk name is looked up in KakaoTalk by the student's name.
 */
export async function createStudentJob(form: FormData): Promise<ActionResult> {
  const user = await requireUser();
  let people: { studentId: number; text: string }[];
  try {
    people = JSON.parse(String(form.get("people") ?? "[]"));
  } catch {
    return { ok: false, error: "받는 사람 정보가 올바르지 않습니다." };
  }
  const { files, problem } = filesOf(form);
  if (problem) return { ok: false, error: problem };
  if (!Array.isArray(people) || people.length === 0) return { ok: false, error: "받는 사람을 한 명 이상 고르세요." };
  if (new Set(people.map((person) => person?.studentId)).size !== people.length) return { ok: false, error: "같은 사람이 두 번 들어 있습니다." };

  const links = studentLinks();
  const studentNames = new Map(currentSnapshot()?.courses.map((course) => [course.studentId, course.name]));
  const recipients: { name: string; text: string; friendId?: number; studentId?: number; byName: boolean }[] = [];
  const doubt = doubtsNow(user.id);
  for (const person of people) {
    const guest = Number.isInteger(person?.studentId) && person.studentId < 0;
    const name = guest
      ? (db.prepare("SELECT name FROM friends WHERE id = ? AND user_id = ?").get(-person.studentId, user.id) as { name: string } | undefined)?.name
      : (links.get(person?.studentId) ?? studentNames.get(person?.studentId)?.trim());
    const messages = typeof person?.text === "string" ? splitMessages(person.text) : [];
    if (!name) return { ok: false, error: guest ? "카톡 친구 목록이 바뀌었습니다. 새로고침한 뒤 다시 골라 주세요." : "학생 정보가 바뀌었습니다. 새로고침한 뒤 다시 골라 주세요." };
    const byName = !guest && !links.has(person.studentId);
    if (recipients.some((recipient) => recipient.name === name)) return { ok: false, error: `‘${name}’이(가) 두 번 들어 있습니다. 한 명을 빼거나 카톡 이름을 넣어 주세요.` };
    // The one friend of that name may be somebody else.
    const why = byName ? doubt({ id: person.studentId, name }) : null;
    if (why) return { ok: false, error: `${name}님: ${why}` };
    if (messages.length === 0 && files.length === 0) return { ok: false, error: `${name}님에게 보낼 문구가 비어 있습니다.` };
    const tooLong = messagesProblem(messages);
    if (tooLong) return { ok: false, error: `${name}님: ${tooLong}` };
    recipients.push({ name, text: messages.join(MESSAGE_BREAK), friendId: guest ? -person.studentId : undefined, studentId: guest ? undefined : person.studentId, byName });
  }
  const twice = recipients.find((one) => one.byName && recipients.some((other) => other !== one && isCalled(other.name, one.name)));
  if (twice) return { ok: false, error: `${twice.name}님과 이름이 같은 사람이 또 들어 있어 같은 카톡방에 두 번 갈 수 있습니다. 한 명을 빼거나 카톡 이름을 넣어 주세요.` };

  // Files first: a job must never exist without the files it was made with.
  const stored = await storeFiles(`hand-${Date.now()}`, files);
  const jobId = transaction(() => {
    const { id } = insertJob({
      userId: user.id,
      title: (recipients[0].text.split(/[\r\n\u001e]/)[0].replaceAll(recipients[0].name, "○○").replaceAll(studentNames.get(recipients[0].studentId ?? 0)?.trim() || recipients[0].name, "○○") || "사진·파일 메시지").slice(0, 40),
      speed: SPEED_PRESETS.normal,
      imageFirst: form.get("imageFirst") === "on",
      recipients,
    });
    addJobFiles(id, stored);
    return id;
  });
  refresh();
  return { ok: true, id: jobId };
}
