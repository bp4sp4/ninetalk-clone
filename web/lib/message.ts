export const NAME_TOKEN = "{이름}";

/**
 * Several messages to one person, sent one after the other, are kept as one text with this between them (a control
 * character nobody can type). So whatever compares, searches or stores a text needs to know nothing about it.
 */
export const MESSAGE_BREAK = "\u001e";
/** Longest single message, and the most messages one person gets at once. */
export const MAX_MESSAGE = 3000;
export const MAX_MESSAGES = 20;

/** The messages of a text, as they go out: trimmed, without empty ones. */
export const splitMessages = (text: string): string[] =>
  text
    .split(MESSAGE_BREAK)
    .map((part) => part.trim())
    .filter(Boolean);

/** Why these messages cannot go out as they are, or null. */
export function messagesProblem(messages: readonly string[]): string | null {
  if (messages.length > MAX_MESSAGES) return `한 사람에게 이어 보내는 메시지는 ${MAX_MESSAGES}개까지입니다.`;
  return messages.some((message) => message.length > MAX_MESSAGE) ? `메시지 하나는 ${MAX_MESSAGE}자까지입니다. 메시지를 나눠 주세요.` : null;
}

/** Picks the honorific or casual version for a recipient and fills in {이름}. */
export function renderMessage(
  name: string,
  senderType: "Honorific" | "TalkDown",
  honorificText: string,
  talkdownText: string,
): string {
  const template = senderType === "TalkDown" && talkdownText.trim() ? talkdownText : honorificText;
  return template.replaceAll(NAME_TOKEN, name);
}

const isHeader = (name: string) => name === "이름" || name.toLowerCase() === "name";

const clean = (name: string) => name.trim().replace(/^"(.*)"$/, "$1").trim();

/** For comparing names: composed Hangul (KakaoTalk names can arrive decomposed), no spaces, lower case. */
export const searchKey = (text: string) => text.normalize("NFC").replace(/\s+/g, "").toLowerCase();

/** Pasted text: one name per line or comma; of several spreadsheet columns the first. */
export function parseNames(input: string): string[] {
  return input
    .split(/[\r\n,]+/)
    .map((name) => clean(name.split("\t")[0]))
    .filter((name) => name.length > 0 && !isHeader(name));
}

/** CSV or spreadsheet export: the first column of each row is the name. */
export function parseCsvNames(input: string): string[] {
  return input
    .replace(/^﻿/, "")
    .split(/\r?\n/)
    .map((line) => clean(line.split(/[,\t]/)[0] ?? ""))
    .filter((name) => name.length > 0 && !isHeader(name));
}
