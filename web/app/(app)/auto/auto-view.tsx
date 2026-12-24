"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import { AttachmentsField } from "@/components/attachments-field";
import { useConfirm } from "@/components/confirm-sheet";
import { cancelAutoRun } from "@/components/auto-banner";
import { NoticeBar } from "@/components/notice-bar";
import { useAction } from "@/components/use-action";
import { approveRun, previewRule, saveDailyLimit, saveRule, saveSender, setRuleEnabled, whyNotOn, type Preview } from "@/lib/auto-actions";
import { addDays, CARE_END, CARE_START, koreanDate, RULE_INFO, tokensFor, withObject, type AdminPeriod, type RuleKind } from "@/lib/auto/rules";
import type { Coming, Run } from "@/lib/auto/store";
import { localDate } from "@/lib/auto/schedule";

type RuleView = {
  kind: RuleKind;
  saved: boolean;
  enabledAt: number | null;
  time: string;
  text: string;
  imageFirst: boolean;
  periods: AdminPeriod[];
  files: { key: string; name: string; size: number }[];
};

const STATUS: Record<Run["status"], { label: string; className: string }> = {
  planned: { label: "곧 보냄", className: "bg-warn-soft text-warn" },
  sending: { label: "보내는 중", className: "bg-accent-soft text-accent" },
  done: { label: "보냄", className: "bg-ok-soft text-ok" },
  empty: { label: "보낼 사람 없음", className: "bg-fill text-muted" },
  held: { label: "확인 필요", className: "bg-danger-soft text-danger" },
  missed: { label: "놓침", className: "bg-danger-soft text-danger" },
  canceled: { label: "취소함", className: "bg-fill text-muted" },
  failed: { label: "문제 있음", className: "bg-danger-soft text-danger" },
};

export function AutoView({ rules, runs, coming, limit, allCareCount, unlinkedCount, sender, problem }: { rules: RuleView[]; runs: Run[]; /** What goes out today and tomorrow. */ coming: Coming[]; limit: number; allCareCount: number; /** Students without a KakaoTalk name: no notice reaches them. */ unlinkedCount: number; sender: { name: string; phone: string }; problem: string }) {
  const { pending, notice, setNotice, run } = useAction();
  /** What was pressed: its answer stands there, not at the top of a long page. */
  const [place, setPlace] = useState("");
  const answerAt = (here: string) => place === here && notice && <NoticeBar notice={notice} onClose={() => setNotice(null)} />;
  const [open, setOpen] = useState<RuleKind | null>(null);
  const [limitText, setLimitText] = useState(String(limit));
  const today = localDate(new Date());
  const { ask, sheet } = useConfirm();
  const router = useRouter();
  const [unsaved, setUnsaved] = useState(false);

  const toggle = async (rule: RuleView) => {
    const info = RULE_INFO[rule.kind];
    const on = rule.enabledAt !== null;
    setPlace(rule.kind);
    setNotice(null);
    // Its text was never looked over: that comes first.
    if (!on && !rule.saved) return open !== rule.kind && openEditor(rule.kind);
    if (!on && open === rule.kind && unsaved) return setNotice({ tone: "error", text: "고친 문구가 아직 저장되지 않았습니다. 저장한 뒤 켜 주세요." });
    const why = on ? null : await whyNotOn(rule.kind).catch(() => "확인하지 못했습니다. 잠시 뒤 다시 눌러 주세요.");
    if (why) return setNotice({ tone: "error", text: why });
    const left = unlinkedCount > 0 ? `\n\n카톡 이름이 연결 안 된 학생 ${unlinkedCount}명에게는 가지 않습니다.` : "";
    const care = rule.text.includes(CARE_START)
      ? `\n\n문구에 올케어반만 받는 부분이 있습니다. 지금 올케어반 학생은 ${allCareCount}명이고, 나머지 학생(보훈대상자)에게는 그 부분이 빠집니다. 올케어반은 SD에서 보훈 쿠폰을 받았는지로 정해지고, SD가 알려 주지 않는 학생만 학생 화면에서 표시합니다.`
      : "";
    const yes = on || (await ask({ title: `${withObject(info.label)} 자동으로 보낼까요?`, body: `${info.when} ${rule.time}에 카톡이 나갑니다.\n그때는 다시 묻지 않으니 문구와 받는 학생을 먼저 확인해 주세요.${left}${care}`, yes: "켜기", no: "켜지 않기", link: unlinkedCount > 0 ? { href: "/students", label: `${unlinkedCount}명 먼저 연결하러 가기` } : undefined }));
    if (yes) run(() => setRuleEnabled(rule.kind, !on));
  };
  const openEditor = async (kind: RuleKind | null) => {
    if (unsaved && !(await ask({ title: "고친 내용을 버릴까요?", body: "아직 저장하지 않았습니다.", yes: "버리기" }))) return;
    setUnsaved(false);
    setOpen(kind);
  };

  return (
    <div>
      {sheet}
      {problem && (
        <p className="mb-4 rounded-2xl bg-warn-soft px-5 py-4 text-[15px] text-warn">
          {problem}. 그동안 자동발송은 나가지 않습니다.{" "}
          <Link href="/students" className="underline">
            학생 화면 보기
          </Link>
        </p>
      )}

      {!problem && (
        <section className="card mb-4 p-5" aria-label="곧 나갈 카톡">
          <h2 className="text-[17px] font-bold">곧 나갈 카톡</h2>
          <dl className="mt-2 space-y-1.5 text-[15px]">
            {[today, addDays(today, 1)].map((date, index) => {
              const items = coming.filter((item) => item.date === date);
              const count = items.reduce((sum, item) => sum + item.people, 0);
              return (
                <div key={date} className="flex gap-3">
                  <dt className="w-10 shrink-0 font-medium text-muted">{index === 0 ? "오늘" : "내일"}</dt>
                  <dd className="min-w-0">
                    {items.length === 0 && <span className="text-muted">{!rules.some((rule) => rule.enabledAt !== null) ? "켜 둔 안내가 없어요" : index === 0 ? "더 나갈 것이 없어요" : "나갈 것이 없어요"}</span>}
                    {items.map((item) => (
                      <p key={item.kind}>
                        {item.time} {RULE_INFO[item.kind].label} <strong>{item.people}명</strong>
                        {item.unlinked > 0 && <span className="text-sm text-warn"> · 카톡 이름이 없어 빠지는 학생 {item.unlinked}명</span>}
                      </p>
                    ))}
                    {count > limit && <p className="text-sm text-warn">모두 {count}명으로 하루 한도 {limit}명을 넘어요. 넘는 안내는 저절로 나가지 않고 확인을 기다려요.</p>}
                  </dd>
                </div>
              );
            })}
          </dl>
          <p className="mt-2 text-sm text-muted">지금 학생 정보로 센 것이라 그사이 출석하거나 시험을 보면 줄어요.</p>
          {unlinkedCount > 0 && (
            <p className="mt-3 flex flex-wrap items-center gap-3 rounded-2xl bg-warn-soft px-4 py-3 text-[15px] text-warn">
              <span className="mr-auto">카톡 이름이 연결 안 된 학생 {unlinkedCount}명에게는 자동발송이 가지 않아요.</span>
              <Link href="/students" className="btn bg-surface">
                연결하러 가기
              </Link>
            </p>
          )}
        </section>
      )}

      <ul className="card mb-8 p-2">
        {rules.map((rule) => {
          const info = RULE_INFO[rule.kind];
          const on = rule.enabledAt !== null;
          return (
            <li key={rule.kind} className="p-4">
              <div className="flex flex-wrap items-center gap-3">
                <div className="min-w-0 flex-1">
                  <p className="text-[17px] font-bold">{info.label}</p>
                  <p className="mt-0.5 text-sm text-body">
                    {info.when} {rule.time} · {info.who}
                    {rule.files.length > 0 && ` · 첨부 ${rule.files.length}개`}
                    {on && rule.kind === "admin" && !rule.periods.some((period) => period.date >= today) && <strong className="text-danger"> · 남은 날짜가 없어 나가지 않습니다</strong>}
                  </p>
                </div>
                <button type="button" className="btn" aria-label={`${RULE_INFO[rule.kind].label} ${open === rule.kind ? "닫기" : "문구와 시간"}`} onClick={() => openEditor(open === rule.kind ? null : rule.kind)}>
                  {open === rule.kind ? "닫기" : "문구와 시간"}
                </button>
                <button
                  type="button"
                  role="switch"
                  aria-checked={on}
                  aria-label={`${info.label} 자동발송`}
                  className="switch"
                  disabled={pending}
                  onClick={() => toggle(rule)}
                />
              </div>
              {place === rule.kind && notice && <div className="mt-3 -mb-4">{answerAt(rule.kind)}</div>}
              {open === rule.kind && (
                // Not by enabledAt: turning the notice off must not throw away a text being written.
                <RuleEditor key={JSON.stringify({ ...rule, enabledAt: null })} rule={rule} pending={pending} onUnsaved={setUnsaved} answer={answerAt(`save ${rule.kind}`)} onSave={(form) => { setPlace(`save ${rule.kind}`); run(() => saveRule(form)); }} />
              )}
            </li>
          );
        })}
      </ul>

      {answerAt("sender")}
      <SenderForm key={`${sender.name} ${sender.phone}`} sender={sender} pending={pending} onSave={(name, phone) => { setPlace("sender"); run(() => saveSender(name, phone)); }} />

      <div className="mb-3 flex flex-wrap items-center gap-2">
        <h2 className="mr-auto text-lg font-bold">자동발송 기록</h2>
        <form
          className="flex items-center gap-2 text-[15px]"
          onSubmit={(event) => {
            event.preventDefault();
            setPlace("runs");
            run(() => saveDailyLimit(Number(limitText)));
          }}
        >
          <label className="flex items-center gap-2 whitespace-nowrap">
            하루 한도
            <input className="input w-20 bg-surface text-right" inputMode="numeric" value={limitText} onChange={(event) => setLimitText(event.target.value.replace(/\D/g, ""))} />명
          </label>
          <button type="submit" className="btn" disabled={pending || limitText === String(limit)}>
            저장
          </button>
        </form>
      </div>
      {answerAt("runs")}
      <ul className="card p-2">
        {runs.map((item) => (
          <li key={item.id} className="flex flex-wrap items-center gap-3 p-4 text-[15px]">
            <span className={`tag ${STATUS[item.status].className}`}>{STATUS[item.status].label}</span>
            <div className="min-w-0 flex-1">
              <p>
                {koreanDate(item.date)} {RULE_INFO[item.kind].label}
                {item.people > 0 && ` · ${item.people}명`}
              </p>
              {item.note && <p className="mt-0.5 text-sm text-muted">{item.note}</p>}
            </div>
            {(item.status === "planned" || item.status === "held") && (
              <button type="button" className="btn" disabled={pending} onClick={async () => {
                  setPlace("runs");
                  const canceled = await cancelAutoRun(item.id);
                  setNotice(canceled ? { tone: "ok", text: "오늘 이 안내는 보내지 않습니다." } : { tone: "error", text: "취소하지 못했습니다. 이미 보내기 시작했을 수 있습니다." });
                  router.refresh();
                }}>
                취소
              </button>
            )}
            {item.date === today && (["held", "missed", "canceled", "failed"].includes(item.status) || (["done", "empty"].includes(item.status) && item.note !== "")) && (
              <button
                type="button"
                className="btn btn-primary"
                disabled={pending}
                onClick={async () => {
                  setPlace("runs");
                  if (await ask({ title: `${withObject(RULE_INFO[item.kind].label)} 지금 보낼까요?`, body: "아직 받지 못한 학생에게만 갑니다. 갔는지 알 수 없는 학생은 빠지니 채팅방에서 확인해 주세요. 카카오톡이 켜져 있어야 합니다. 보내는 동안에는 마우스와 키보드를 잠시 쉬어 주세요.", yes: "보내기" })) run(() => approveRun(item.id));
                }}
              >
                {item.jobId === null ? "지금 보내기" : "못 받은 사람에게 보내기"}
              </button>
            )}
          </li>
        ))}
        {runs.length === 0 && <li className="p-12 text-center text-[15px] text-muted">아직 자동으로 보낸 안내가 없습니다.</li>}
      </ul>
    </div>
  );
}

function SenderForm({ sender, pending, onSave }: { sender: { name: string; phone: string }; pending: boolean; onSave: (name: string, phone: string) => void }) {
  const [name, setName] = useState(sender.name);
  const [phone, setPhone] = useState(sender.phone);
  return (
    <form
      className="card mb-8 flex flex-wrap items-center gap-3 p-5 text-[15px]"
      onSubmit={(event) => {
        event.preventDefault();
        onSave(name, phone);
      }}
    >
      <div className="mr-auto">
        <h2 className="font-bold">문구에 들어가는 내 정보</h2>
        <p className="mt-0.5 text-sm text-muted">{"{담당자}와 {담당자번호} 자리에 들어갑니다."}</p>
      </div>
      <input className="input w-32" aria-label="담당자 이름" placeholder="이름" value={name} onChange={(event) => setName(event.target.value)} />
      <input className="input w-44" aria-label="담당자 번호" placeholder="010-0000-0000" inputMode="tel" value={phone} onChange={(event) => setPhone(event.target.value)} />
      <button type="submit" className="btn" disabled={pending || (name === sender.name && phone === sender.phone)}>
        저장
      </button>
    </form>
  );
}

const NO_PERIOD: AdminPeriod = { date: "", from: "", to: "", docs: "" };
const PERIOD_FIELDS = [
  ["date", "보내는 날"],
  ["from", "신청 시작"],
  ["to", "신청 마감"],
  ["docs", "서류 마감"],
] as const;

function RuleEditor({ rule, pending, answer, onUnsaved, onSave }: { rule: RuleView; pending: boolean; /** What the last save said. */ answer: ReactNode; onUnsaved: (unsaved: boolean) => void; onSave: (form: FormData) => void }) {
  const [text, setText] = useState(rule.text);
  const [time, setTime] = useState(rule.time);
  const [periods, setPeriods] = useState([0, 1, 2, 3].map((index) => rule.periods[index] ?? NO_PERIOD));
  const usedPeriods = periods.filter((period) => Object.values(period).some(Boolean));
  const [imageFirst, setImageFirst] = useState(rule.imageFirst);
  const [saved, setSaved] = useState(rule.files);
  const [files, setFiles] = useState<File[]>([]);
  const [date, setDate] = useState(() => localDate(new Date()));
  const [preview, setPreview] = useState<Preview | "loading" | "none" | null>(null);

  const unsaved =
    text.trim() !== rule.text.trim() ||
    time !== rule.time ||
    imageFirst !== rule.imageFirst ||
    files.length > 0 ||
    saved.length !== rule.files.length ||
    JSON.stringify(usedPeriods) !== JSON.stringify(rule.periods);
  useEffect(() => onUnsaved(unsaved), [unsaved, onUnsaved]);

  const save = () => {
    const form = new FormData();
    form.set("kind", rule.kind);
    form.set("time", time);
    form.set("text", text);
    if (imageFirst) form.set("imageFirst", "on");
    if (rule.kind === "admin") form.set("periods", JSON.stringify(usedPeriods));
    saved.forEach((file) => form.append("keepFiles", file.key));
    files.forEach((file) => form.append("files", file));
    onSave(form);
  };

  return (
    <div className="mt-4 grid gap-6 rounded-2xl border border-border p-5 lg:grid-cols-2">
      <div className="space-y-3">
        {!rule.saved && <p className="rounded-2xl bg-accent-soft px-4 py-3 text-[15px] font-medium text-[#1957c2]">처음 쓰는 안내예요. 문구와 시간을 확인하고 저장하면 켤 수 있어요.</p>}
        <label className="flex items-center gap-3 text-[15px] font-medium">
          보내는 시간
          <input type="time" className="input w-36" min="08:00" max="20:59" value={time} onChange={(event) => setTime(event.target.value)} />
        </label>
        {rule.kind === "admin" && (
          <fieldset className="text-[15px]">
            <legend className="mb-1 font-medium">분기마다 보내는 날과 신청 기간</legend>
            <div className="space-y-2">
              {periods.map((period, index) => (
                <div key={index} className="grid grid-cols-2 gap-2 rounded-2xl bg-fill p-3">
                  {PERIOD_FIELDS.map(([field, label]) => (
                    <label key={field} className="text-sm text-muted">
                      {label}
                      <input
                        type="date"
                        className="input mt-0.5 bg-surface text-foreground"
                        aria-label={`${index + 1}번째 ${label}`}
                        value={period[field]}
                        onChange={(event) => setPeriods(periods.map((old, i) => (i === index ? { ...old, [field]: event.target.value } : old)))}
                      />
                    </label>
                  ))}
                </div>
              ))}
            </div>
          </fieldset>
        )}
        <textarea className="input min-h-56 leading-relaxed" aria-label="문구" maxLength={3000} value={text} onChange={(event) => setText(event.target.value)} />
        <div className="flex flex-wrap gap-1">
          {tokensFor(rule.kind).map((token) => (
            <button key={token} type="button" className="btn px-2 py-1 text-xs" onClick={() => setText(text + token)}>
              {token}
            </button>
          ))}
          <button type="button" className="btn px-2 py-1 text-xs" onClick={() => setText(`${text}\n${CARE_START}\n\n${CARE_END}`)}>
            올케어반만 받는 부분
          </button>
        </div>
        <AttachmentsField files={files} onChange={setFiles} saved={saved} onRemoveSaved={(key) => setSaved(saved.filter((file) => file.key !== key))} />
        <label className="flex items-center gap-3 text-[15px]">
          <input type="checkbox" className="check" checked={imageFirst} onChange={(event) => setImageFirst(event.target.checked)} />
          사진·파일을 문구보다 먼저 보내기
        </label>
        {answer && <div className="-mb-3">{answer}</div>}
        <button type="button" className="btn btn-primary btn-big" disabled={pending} onClick={save}>
          {pending ? "저장하는 중…" : "저장"}
        </button>
      </div>

      <div className="text-[15px]">
        <div className="mb-2 flex flex-wrap items-center gap-2">
          <p className="mr-auto font-bold">이날은 누가 받나요?</p>
          <input type="date" className="input w-40" aria-label="미리 볼 날짜" value={date} onChange={(event) => setDate(event.target.value)} />
          <button
            type="button"
            className="btn"
            onClick={async () => {
              setPreview("loading");
              setPreview((await previewRule(rule.kind, date).catch(() => null)) ?? "none");
            }}
          >
            보기
          </button>
        </div>
        <p className="mb-3 text-sm text-muted">저장한 문구와 마지막으로 불러온 학생 정보 기준입니다. 보내지는 않습니다.</p>
        {preview === "loading" && <p className="text-muted">확인하는 중…</p>}
        {preview === "none" && <p className="text-danger">담당 학생을 불러온 뒤 날짜를 확인해 주세요.</p>}
        {preview && typeof preview === "object" && (
          <>
            <p className="mb-2">
              받는 학생 <strong>{preview.people.length}명</strong> · 빠지는 학생 {preview.skipped.length}명
            </p>
            <ul className="max-h-96 space-y-4 overflow-y-auto rounded-2xl bg-chat p-4">
              {preview.people.map((person, index) => (
                <li key={index} className="flex flex-col items-end">
                  <p className="mb-1 text-xs text-[#3b4a57]">
                    {person.kakaoName}
                    {person.allCare && " · 올케어반"}
                  </p>
                  <p className="max-w-[90%] rounded-2xl rounded-tr-md bg-kakao px-3.5 py-2.5 leading-relaxed break-words whitespace-pre-wrap text-kakao-ink">{person.text}</p>
                </li>
              ))}
              {preview.skipped.map((person, index) => (
                <li key={`skip-${index}`} className="text-xs text-[#3b4a57]">
                  {person.name} — {person.reason}
                </li>
              ))}
            </ul>
          </>
        )}
      </div>
    </div>
  );
}
