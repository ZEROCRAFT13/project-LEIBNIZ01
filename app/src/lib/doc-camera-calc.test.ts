import { describe, expect, it } from "vitest";
import { CAMERA_KINDS, enoughForA4, pickCamera, rotatedSize, shotFileName } from "./doc-camera-calc";
import { guessKind } from "./document-calc";

const face = { id: "a", label: "Integrated Camera" };
const phone = { id: "b", label: "Android Webcam (18d1:4eed)" };

describe("pickCamera", () => {
  it("前に選んだカメラを使う", () => expect(pickCamera([face, phone], "a")).toBe(face));
  it("選んでいなければ、スマホを使う", () => expect(pickCamera([face, phone], null)).toBe(phone));
  it("つなぎ直して番号が変わっても、スマホを使う", () => expect(pickCamera([face, phone], "old")).toBe(phone));
  it("スマホがなければ、最初のカメラを使う", () => expect(pickCamera([face], null)).toBe(face));
  it("前に選んだスマホが外れていたら、ほかのカメラに替えない", () => expect(pickCamera([face], "b")).toBeNull());
  it("カメラがなければ null", () => expect(pickCamera([], null)).toBeNull());
});

describe("shotFileName", () => {
  it("種類と、日本時間の日時を入れる", () =>
    expect(shotFileName("warranty_card", new Date("2026-12-27T16:05:09Z"))).toBe("保証書 2026-12-28 010509.jpg"));
  it.each(CAMERA_KINDS)("%s は、取り込みの側でも同じ種類になる", (kind) =>
    expect(guessKind(shotFileName(kind, new Date()), "", { mime: "image/jpeg", ext: "jpg" })).toBe(kind));
});

it("横倒しにすると、幅と高さが入れ替わる", () => {
  expect(rotatedSize(1920, 1080, 90)).toEqual({ width: 1080, height: 1920 });
  expect(rotatedSize(1920, 1080, 180)).toEqual({ width: 1920, height: 1080 });
});

it("A4 の目安は 2,338×1,654 以上（向きは問わない）", () => {
  expect(enoughForA4(1920, 1080)).toBe(false);
  expect(enoughForA4(1654, 2338)).toBe(true);
  expect(enoughForA4(3840, 1653)).toBe(false);
});
