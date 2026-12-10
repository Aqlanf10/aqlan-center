import assert from "node:assert/strict";
import { test } from "node:test";
import { inspectRehearsalIdentity } from "./governance-rehearsal-gate.mjs";

const target = [{ database: "test_rehearsal", read_only: true }];
const tables = [{ control: true, registry: true }];
const ready = [{ active: true, ready: true, aligned: true }];
function fake(...answers) {
  const calls = [];
  return { calls, async query(sql) {
    calls.push(sql);
    if (/^BEGIN/.test(sql)) return { rows: [] };
    if (sql === "ROLLBACK") {
      if (answers[0] instanceof Error) throw answers[0];
      return { rows: [] };
    }
    assert.match(sql, /^SELECT\b/);
    const rows = answers.shift();
    if (rows instanceof Error) throw rows;
    return { rows };
  }};
}

test("requires an explicit isolated target and does not query otherwise", async () => {
  const c = fake();
  assert.deepEqual((await inspectRehearsalIdentity(c, "")).reasons, ["ISOLATED_TARGET_REQUIRED"]);
  assert.equal(c.calls.length, 0);
});

test("wrong destination stops before schema inspection", async () => {
  const c = fake(target);
  assert.deepEqual((await inspectRehearsalIdentity(c, "other")).reasons, ["TARGET_OR_READ_ONLY_MISMATCH"]);
  assert.equal(c.calls.length, 3);
  assert.equal(c.calls.at(-1), "ROLLBACK");
});

test("rejects a session that is not read-only", async () => {
  const c = fake([{ ...target[0], read_only: false }]);
  assert.equal((await inspectRehearsalIdentity(c, "test_rehearsal")).prerequisitesPass, false);
  assert.equal(c.calls.length, 3);
});

test("missing authority tables block without trying to query them", async () => {
  const c = fake(target, [{ control: false, registry: false }]);
  assert.deepEqual((await inspectRehearsalIdentity(c, "test_rehearsal")).reasons, ["CONTROL_MISSING", "REGISTRY_MISSING"]);
  assert.equal(c.calls.length, 4);
});

test("missing singleton blocks", async () => {
  const c = fake(target, tables, []);
  assert.deepEqual((await inspectRehearsalIdentity(c, "test_rehearsal")).reasons, ["CONTROL_OR_REGISTRY_STATE_MISSING"]);
});

test("active flags alone do not excuse mismatched provenance", async () => {
  const c = fake(target, tables, [{ ...ready[0], aligned: false }]);
  assert.deepEqual((await inspectRehearsalIdentity(c, "test_rehearsal")).reasons, ["PROVENANCE_UNALIGNED"]);
});

test("quarantined control and unfinished registry are separate blockers", async () => {
  const c = fake(target, tables, [{ active: false, ready: false, aligned: true }]);
  assert.deepEqual((await inspectRehearsalIdentity(c, "test_rehearsal")).reasons, ["CONTROL_NOT_ACTIVE", "REGISTRY_NOT_READY"]);
});

test("passing prerequisites never grants cutover authority", async () => {
  const c = fake(target, tables, ready);
  assert.deepEqual(await inspectRehearsalIdentity(c, "test_rehearsal"), { prerequisitesPass: true, cutoverAuthorized: false, reasons: [] });
  assert.equal(c.calls.at(-1), "ROLLBACK");
});

test("query errors are withheld and cause rollback", async () => {
  const c = fake(target, new Error("private database details"));
  assert.deepEqual((await inspectRehearsalIdentity(c, "test_rehearsal")).reasons, ["INSPECTION_FAILED"]);
  assert.equal(c.calls.at(-1), "ROLLBACK");
});

test("transaction cleanup failure suppresses positive evidence", async () => {
  const c = fake(target, tables, ready, new Error("connection lost"));
  assert.deepEqual((await inspectRehearsalIdentity(c, "test_rehearsal")).reasons, ["TRANSACTION_CLEANUP_FAILED"]);
});
