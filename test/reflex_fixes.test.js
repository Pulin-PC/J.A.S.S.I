// The quick parser (public/reflex.js) must never act on words that only point at something ("that link"), and never
// take ordinary talk for a command. Every sentence here is one J.A.S.S.I got wrong on 1 and 2 Dec 2026.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Parser } from "../public/reflex.js";

const p = new Parser([{ name: "Aditi", aliases: [] }, { name: "Mom", aliases: ["maa"] }, { name: "Riya", aliases: [] }], []);
const kinds = t => p.parse(t).map(s => s.kind);
const msg = t => p.parse(t).find(s => s.kind === "message")?.args;

test("words that point at something still to be found are never sent as the message: the brain takes it", () => {
  for (const t of ["Send that link to Aditi on WhatsApp.", "send that report to Aditi on WhatsApp", "whatsapp aditi the link", "message aditi the details",
    "send the YouTube link of Saiba written by Aditya Rekhari to Aditi on WhatsApp", "send those results to mom", "send the summary to riya"])
    assert.ok(!kinds(t).includes("message"), t);
  assert.ok(!kinds("Do a quick browser lookup and see which perfume is best under 500 rupees in India and send that link to Aditi on WhatsApp.").includes("message"));
  assert.ok(!kinds("I do a short research on best perfumes under 500 rupees and send that report to Aditi on WhatsApp.").includes("message"));
});

test("real messages still go straight out, and words said with 'saying' go exactly as spoken", () => {
  assert.deepEqual(msg("send hi to Mom on WhatsApp"), { to: "Mom", text: "hi" });
  assert.deepEqual(msg("tell aditi that the report is ready"), { to: "Aditi", text: "the report is ready" });
  assert.deepEqual(msg("message aditi that I am running late"), { to: "Aditi", text: "I am running late" });
  assert.deepEqual(msg("tell riya the price is 500"), { to: "Riya", text: "the price is 500" });
  assert.deepEqual(msg("send good night to aditi"), { to: "Aditi", text: "good night" });
  assert.deepEqual(msg("message aditi saying the link"), { to: "Aditi", text: "the link" });
  assert.deepEqual(msg("message aditi: that link"), { to: "Aditi", text: "that link" });
});

test("a whole sentence decides: 'play <song>' plays that song, 'focus on …' is not Focus mode", () => {
  assert.deepEqual(p.parse("play Sahiba by Aditya Rikhari").map(s => [s.kind, s.args.q]), [["play", "Sahiba by Aditya Rikhari"]]);
  assert.deepEqual(p.parse("Play Lut Gaya").map(s => [s.kind, s.args.q]), [["play", "Lut Gaya"]]);
  assert.deepEqual(kinds("play"), ["media"]);
  assert.ok(!kinds("Focus on the cricket ball").includes("protocol"));
  assert.deepEqual(kinds("focus"), ["protocol"]);
});

test("the brief is a short command; the same words inside ordinary talk are not", () => {
  assert.deepEqual(kinds("brief me"), ["brief"]);
  assert.deepEqual(kinds("how's the business today"), ["brief"]);
  assert.ok(!kinds("So it even makes calls and stuff. And it'll-- it has access to your calendar, so it'll give you a daily morning brief of what you're doing").includes("brief"));
});

test("a file J.A.S.S.I made (an essay, a Word doc) is never sent as the words of a message (2 Dec, 04:41)", () => {
  for (const t of ["Send the perfume essay to Aditi on WhatsApp.", "I want you to send the essay to Aditi on WhatsApp.",
    "I want you to send the essay, whatever you have generated on perfumes from your previous background task to Aditi.",
    "send the word file to aditi", "send her the word doc on whatsapp", "send the presentation to riya", "send my resume to mom"])
    assert.ok(!kinds(t).includes("message"), t);
  assert.deepEqual(msg("tell aditi the essay is done"), { to: "Aditi", text: "the essay is done" }, "a sentence about it is still a message");
});
