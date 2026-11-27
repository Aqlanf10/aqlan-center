import { Client } from "pg";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, expect, it } from "vitest";
import { baseUrl, harness } from "./_server";

let browser: Browser;
let db: Client;
let doctor: number;
let cookie: string;

beforeAll(async () => {
  const h = await harness();
  expect(new URL(h.seeded.dbUrl).pathname).toBe("/aqlan_sec_http");
  db = new Client({ connectionString: h.seeded.dbUrl, ssl: false });
  await db.connect();
  doctor = (await db.query("SELECT party_id FROM users WHERE username='secdoctora'")).rows[0].party_id;
  cookie = h.sessions.doctorA.cookie;
  browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined });
});
afterAll(async () => {
  await browser?.close();
  await db?.end();
});

async function visitCase(
  label: string, upper: string | null, lower: string | null,
  verify: (page: Page, caseId: number, patientId: number) => Promise<void>,
) {
  const patient = await db.query(
    "INSERT INTO patients (patient_number, full_name, primary_doctor_id) VALUES ($1,$2,$3) RETURNING id",
    ["TRIAL-" + label, "Synthetic " + label, doctor],
  );
  const patientId = patient.rows[0].id;
  const caseRow = await db.query(
    "INSERT INTO ortho_cases (patient_id, appliance, arches, slot, upper_wire, lower_wire, created_by) VALUES ($1,'fixed_metal','both','022',$2,$3,'fixture') RETURNING id",
    [patientId, upper, lower],
  );
  const context = await browser.newContext({ timezoneId: "Asia/Aden" });
  try {
    const [name, ...value] = cookie.split("=");
    await context.addCookies([{ name, value: value.join("="), url: baseUrl }]);
    const page = await context.newPage();
    await page.goto(baseUrl + "/patients/" + patientId + "?tab=ortho");
    await verify(page, caseRow.rows[0].id, patientId);
  } finally {
    await context.close();
  }
}

it.each([
  { label: "notes", upper: "014 NiTi", lower: "012 NiTi" },
  { label: "unset", upper: null, lower: null },
  { label: "custom", upper: "Custom upper", lower: "Custom lower" },
  { label: "change", upper: "014 NiTi", lower: "012 NiTi" },
])("preserves both arches except for an explicit edit ($label)", async ({ label, upper, lower }) => {
  await visitCase(label, upper, lower, async (page, caseId) => {
    const tab = page.getByRole("button", { name: /الشدّات والجلسات|Tightening.*Sessions/i });
    await tab.click();
    const upperInput = page.getByPlaceholder("0.016×0.022 NiTi", { exact: true });
    expect(await upperInput.inputValue()).toBe(upper ?? "");
    expect(await page.getByPlaceholder("0.016 NiTi", { exact: true }).inputValue()).toBe(lower ?? "");
    const expectedUpper = label === "change" ? "016 SS" : upper;
    if (expectedUpper !== upper) await upperInput.fill(expectedUpper!);
    const note = "Synthetic note " + label;
    await page.getByPlaceholder(/تبديل الأسلاك، ربط|Wire change, ties/).fill(note);
    const [response] = await Promise.all([
      page.waitForResponse(r => r.url().endsWith("/workspace") && r.request().method() === "PUT"),
      page.getByRole("button", { name: /حفظ واعتماد الشدّة|حفظ كمسودة للمراجعة|Save Session Draft|Save & Approve Adjustment/ }).click(),
    ]);
    expect(response.ok()).toBe(true);
    await page.reload();
    await tab.click();
    await page.getByText(note, { exact: true }).first().waitFor();
    const { rows } = await db.query(
      "SELECT c.upper_wire, c.lower_wire, a.upper_wire AS session_upper, a.lower_wire AS session_lower FROM ortho_cases c JOIN ortho_adjustments a ON a.case_id=c.id WHERE c.id=$1",
      [caseId],
    );
    expect(rows).toEqual([{ upper_wire: expectedUpper, lower_wire: lower, session_upper: expectedUpper, session_lower: lower }]);
  });
});

it("keeps the selected photo date, stage, view and source in the patient archive", async () => {
  await visitCase("media", null, null, async (page, caseId, patientId) => {
    await page.getByRole("button", { name: /الصور والأشعة|Media & 3D/ }).click();
    const input = page.locator('input[type=file][multiple]').first();
    const panel = input.locator('xpath=ancestor::div[contains(@class,"border-dashed")][last()]');
    await panel.locator("select").filter({ has: page.locator('option[value="T2"]') }).selectOption("T2");
    await panel.locator("select").filter({ has: page.locator('option[value="intraoral_left"]') }).selectOption("intraoral_left");
    await panel.locator('input[type=date]').fill("2026-09-10");
    await panel.locator('input[type=text]').fill("Synthetic camera");
    const [response] = await Promise.all([
      page.waitForResponse(r => r.url().endsWith("/api/ortho/" + caseId + "/media") && r.request().method() === "POST"),
      input.setInputFiles({ name: "trial.png", mimeType: "image/png", buffer: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/W2YAAAAASUVORK5CYII=", "base64") }),
    ]);
    expect(response.ok()).toBe(true);
    const { documentId } = await response.json();
    const { rows } = await db.query(
      "SELECT patient_id, ortho_case_id, photo_stage, photo_view, taken_on::text, note FROM patient_documents WHERE id=$1",
      [documentId],
    );
    expect(rows).toEqual([{ patient_id: patientId, ortho_case_id: caseId, photo_stage: "T2", photo_view: "intraoral_left", taken_on: "2026-09-10", note: "Synthetic camera" }]);
    const workspace = await page.request.get(baseUrl + "/api/ortho/" + caseId + "/workspace");
    expect((await workspace.json()).workspace.media).toContainEqual(expect.objectContaining({
      id: "doc-" + documentId, stage: "T2", viewType: "intraoral_left", captureDate: "2026-09-10",
    }));
  });
});
