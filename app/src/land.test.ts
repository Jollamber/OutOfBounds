import assert from "node:assert/strict";
import { test } from "node:test";
import { landStatus, type Land, type LandKind, type Parcel } from "./land.ts";

const land = (kind: LandKind, detail = "") => ({ kind, name: kind, detail, src: "" }) as Land;
const parcel = (cls: Parcel["cls"]) => ({ cls }) as Parcel;
const tones = (l: Land[], p: Parcel[]) => landStatus(l, p).map((s) => s.tone);

test("unmapped land is treated as private", () => {
  assert.deepEqual(tones([], [parcel("other")]), ["private"]);
  assert.deepEqual(tones([], []), ["private"]);
});
test("federal land inside a WMA reports both", () => {
  assert.deepEqual(tones([land("federal", "open"), land("wma")], [parcel("federal")]), ["federal", "wma"]);
});
test("a private owner inside mapped public land warns first", () => {
  assert.equal(tones([land("federal", "open")], [parcel("other")])[0], "warning");
});
test("a private inholding is not described as WMA or open land", () => {
  assert.deepEqual(tones([land("wma_private")], [parcel("other")]), ["wma_private"]);
});
test("the wider area's record never softens a private or closed spot", () => {
  const around = [land("federal", "open"), land("wma")];
  assert.deepEqual(tones([land("wma_private"), ...around], [parcel("other")]), ["wma_private"]);
  const closed = landStatus([land("wma_limited", "no hunting"), ...around], [parcel("federal")]);
  assert.deepEqual(closed.map((s) => s.tone), ["wma_limited", "federal"]);
  assert.ok(closed.every((s) => !/open to the public/.test(s.body)));
});
test("tribal land is not presented as public", () => {
  assert.deepEqual(tones([], [parcel("tribal")]), ["warning"]);
});
test("16th Section land is not presented as public", () => {
  assert.deepEqual(tones([land("section16")], [parcel("school")]), ["section16"]);
  assert.match(landStatus([land("section16")], [])[0].body, /Not open public land/);
});
test("government ownership without a public land record is unconfirmed", () => {
  assert.deepEqual(tones([], [parcel("federal")]), ["warning"]);
});
test("city and county parcels are not called private", () => {
  assert.deepEqual(tones([], [parcel("local")]), ["local"]);
});
