import { test } from "node:test";
import assert from "node:assert/strict";
import { agreementTotal, parseAgreementInput } from "../src/lib/developer-agreement";

test("total = price per flat x flats (HET Khadeza A-4 shape: 2.40cr x 8)", () => {
  assert.equal(agreementTotal({ numberOfFlats: 8, numberOfFloors: 8, sizeSft: 2850, pricePerFlat: 24000000, pricePerSft: 0 }), 192000000);
});

test("total falls back to size x price per sft x count, floors when no flats", () => {
  assert.equal(agreementTotal({ numberOfFlats: 0, numberOfFloors: 8, sizeSft: 2850, pricePerFlat: 0, pricePerSft: 8000 }), 2850 * 8000 * 8);
  assert.equal(agreementTotal({ numberOfFlats: 0, numberOfFloors: 0, sizeSft: 1000, pricePerFlat: 0, pricePerSft: 5000 }), 5000000);
  assert.equal(agreementTotal({ numberOfFlats: 2, numberOfFloors: 0, sizeSft: 0, pricePerFlat: 0, pricePerSft: 0 }), 0);
});

test("parse validates name, type, negatives, fractional counts", () => {
  const ok = parseAgreementInput({ projectName: "HET Khadeza", projectType: "residential", address: "Jolshiri Abashon", numberOfFlats: "8", numberOfFloors: 8, sizeSft: 2850, pricePerSft: 8421 });
  assert.equal(ok.projectType, "RESIDENTIAL");
  assert.equal(ok.totalPrice, Math.round(2850 * 8421 * 8));
  assert.throws(() => parseAgreementInput({ projectType: "PLOT" }), /Project name/);
  assert.throws(() => parseAgreementInput({ projectName: "X", projectType: "SHOP" }), /Residential, Commercial or Plot/);
  assert.throws(() => parseAgreementInput({ projectName: "X", pricePerFlat: -1 }), /at least 0/);
  assert.throws(() => parseAgreementInput({ projectName: "X", numberOfFlats: 2.5 }), /whole number/);
  assert.throws(() => parseAgreementInput({ projectName: "X", sizeSft: "abc" }), /must be a number/);
});
