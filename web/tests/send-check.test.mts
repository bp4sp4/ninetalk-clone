import assert from "node:assert/strict";
import { test } from "node:test";
import { accountNote, sendProblem, type Needs } from "../lib/send-check.ts";

const text: Needs = { photos: false, files: false, multi: false };
const ready = { status: "Ready", images: true, files: true, multi: true };

test("why a send cannot start now", () => {
  assert.equal(sendProblem(ready, { photos: true, files: true, multi: true }), null);
  assert.match(sendProblem(null, text)!, /켜져 있지 않습니다/);
  assert.match(sendProblem({ ...ready, status: "Locked" }, text)!, /카카오톡 잠금/);
  assert.match(sendProblem({ ...ready, status: "SendMessage" }, text)!, /다른 작업 중/);
  assert.equal(sendProblem({ status: "Ready" }, text), null); // an old PC program can send plain text
  assert.match(sendProblem({ status: "Ready" }, { ...text, photos: true })!, /사진/);
  assert.match(sendProblem({ ...ready, files: false }, { ...text, files: true })!, /파일/);
  assert.match(sendProblem({ ...ready, multi: undefined }, { ...text, multi: true })!, /새 버전/);
});

test("the account is only named when it is not obvious", () => {
  assert.equal(accountNote({ kakao_account: null }), "");
  assert.equal(accountNote(null), "");
  assert.match(accountNote({ kakao_account: "sandboxed" }), /샌드박스/);
});
