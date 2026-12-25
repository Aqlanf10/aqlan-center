import { afterAll, beforeAll, expect, it } from "vitest";
import type { Page } from "playwright";
import { openCanonicalJourney, type CanonicalJourney } from "./_canonical-journey-harness";

const accounts = {
  owner: { username: "syn-studio-owner", role: "admin", display: "مالك اختباري" },
  doctor: { username: "syn-studio-doctor", role: "doctor", display: "طبيب تقويم اختباري", doctor: true, patientScope: "own", grants: { "clinical.ortho.view": true, "clinical.xrays.view": true } },
  photoDoctor: { username: "syn-studio-recorder", role: "doctor", display: "طبيب إدخال اختباري", doctor: true, patientScope: "own",
    grants: { "clinical.ortho.view": true, "clinical.ortho.edit": true, "clinical.xrays.view": true } },
  desk: { username: "syn-studio-desk", role: "reception", display: "استقبال اختباري", patientScope: "all", grants: { "patients.operational-summary.view": true } },
} as const;

let journey: CanonicalJourney<keyof typeof accounts>;
beforeAll(async () => {
  journey = await openCanonicalJourney({ accounts, ownerKey: "owner", portOffset: 161 });
  await journey.db.query(
    `INSERT INTO appointment_services
       (code, name_ar, specialty, legacy_type, default_duration_minutes, created_by)
     VALUES ('ORTHO_FOLLOW_UP', 'متابعة تقويم اصطناعية', 'orthodontics', 'follow_up', 10, 'synthetic')`,
  );
}, 300_000);
afterAll(async () => { await journey?.close(); });

async function syntheticCase(number: string, doctor = journey.parties.doctor) {
  const { rows: [patient] } = await journey.db.query<{ id: number }>(
    "INSERT INTO patients(patient_number,full_name,primary_doctor_id) VALUES($1,$2,$3) RETURNING id",
    [number, "ملف تقويم اصطناعي", doctor],
  );
  const { rows: [ortho] } = await journey.db.query<{ id: number }>(
    `INSERT INTO ortho_cases(patient_id,appliance,arches,slot,status,phase,start_date,planned_months,responsible_doctor_id,created_by)
     VALUES($1,'fixed_metal','both','022','active','leveling',CURRENT_DATE,18,$2,'synthetic') RETURNING id`,
    [patient.id, doctor],
  );
  return { patientId: patient.id, caseId: ortho.id };
}

async function openStudio(page: Page, patientId: number) {
  await page.goto(`${journey.baseUrl}/patients/${patientId}?tab=treatment&sub=ortho`);
  const studio = page.getByTestId("canonical-orthocore-studio");
  await studio.getByText("فتح استوديو OrthoCore المتقدم", { exact: true }).click();
  await studio.getByRole("button", { name: "الاستبيان", exact: true }).waitFor();
  return studio;
}

it.each([390, 1280])("keeps both questionnaire edits in the same Studio during a real save at %ipx", async width => {
  const { patientId, caseId } = await syntheticCase("SYN-SURVEY-" + width);
  const context = await journey.browser.newContext({ viewport: { width, height: 850 }, locale: "ar" });
  const page = await context.newPage();
  const path = `/api/ortho/${caseId}/workspace`;
  let releaseFirst!: () => void;
  const release = new Promise<void>(resolve => { releaseFirst = resolve; });
  const versions: number[] = [];
  try {
    await journey.browserLogin(page, "owner");
    const studio = await openStudio(page, patientId);
    await studio.getByRole("button", { name: "الاستبيان", exact: true }).click();
    const medical = studio.getByRole("group", { name: "التاريخ الطبي والأمراض المزمنة" });
    const dental = studio.getByRole("group", { name: "التاريخ السني والعلاجات السابقة" });
    const originalUrl = page.url();
    // Hold only the first authentic server response. Both edits still pass through
    // the built route and the database version check.
    await page.route("**" + path, async route => {
      if (route.request().method() !== "PUT") return route.continue();
      const response = await route.fetch();
      if (response.status() === 200) {
        versions.push((await response.json()).version);
        if (versions.length === 1) {
          await release;
        }
      }
      await route.fulfill({ response });
    });
    await medical.getByRole("button", { name: "لا يوجد", exact: true }).click();
    await expect.poll(() => versions.length, { timeout: 15_000 }).toBe(1);
    await dental.getByRole("button", { name: "مسجل", exact: true }).click();
    await dental.getByRole("textbox").fill("مراجعة سنية اصطناعية");
    releaseFirst();
    await expect.poll(() => versions.length, { timeout: 12_000 }).toBe(2);
    expect(versions[1]).toBe(versions[0] + 1);
    expect(page.url()).toBe(originalUrl);
    expect(await dental.getByRole("textbox").inputValue()).toBe("مراجعة سنية اصطناعية");
    expect(await medical.getByRole("button", { name: "لا يوجد", exact: true }).getAttribute("aria-pressed")).toBe("true");

    await openStudio(page, patientId);
    await studio.getByRole("button", { name: "الاستبيان", exact: true }).click();
    expect(await medical.getByRole("button", { name: "لا يوجد", exact: true }).getAttribute("aria-pressed")).toBe("true");
    expect(await dental.getByRole("textbox").inputValue()).toBe("مراجعة سنية اصطناعية");
  } finally {
    releaseFirst();
    await context.close();
  }
}, 90_000);

it("records one adjustment and report in the same case, resolves its responsible doctor for booking and protects its media", async () => {
  const { patientId, caseId } = await syntheticCase("SYN-ORTHO-LINKS");
  const context = await journey.browser.newContext({ viewport: { width: 1280, height: 900 }, locale: "ar" });
  try {
    const page = await context.newPage();
    await journey.browserLogin(page, "owner");
    const studio = await openStudio(page, patientId);
    await studio.getByRole("button", { name: "الشدّات والجلسات", exact: true }).click();
    await studio.getByPlaceholder(/تبديل الأسلاك/).fill("مراجعة شدّة اصطناعية");
    await studio.getByRole("button", { name: "حفظ كمسودة للمراجعة", exact: true }).click();
    await expect.poll(async () =>
      (await journey.db.query("SELECT done, is_draft FROM ortho_adjustments WHERE case_id=$1", [caseId])).rows,
    { timeout: 15_000 }).toEqual([{ done: "مراجعة شدّة اصطناعية", is_draft: true }]);

    await studio.getByRole("button", { name: "التقارير والطباعة", exact: true }).click();
    await studio.locator("textarea[rows='14']").fill("تقرير تقويم اصطناعي محفوظ");
    await studio.getByRole("button", { name: "حفظ نسخة التقرير في الملف", exact: true }).click();
    await expect.poll(async () =>
      (await journey.db.query("SELECT workspace_json->'customReports'->0->>'body' AS body FROM ortho_case_workspaces WHERE case_id=$1", [caseId])).rows,
    { timeout: 12_000 }).toEqual([{ body: "تقرير تقويم اصطناعي محفوظ" }]);

    await studio.getByRole("button", { name: "طباعة / حفظ PDF", exact: true }).click();
    const sheet = studio.locator("article.print-sheet");
    await sheet.waitFor();
    expect(await sheet.innerText()).toContain("تقرير تقويم اصطناعي محفوظ");
    const audits = () => journey.db.query(
      "SELECT action FROM audit_log WHERE entity='ortho_report' AND entity_id=$1 AND action='ortho.presentation.export'",
      [String(caseId)],
    );
    expect((await audits()).rows).toHaveLength(0);
    // Headless Chromium leaves window.print() active, preventing a later
    // printToPDF. Observe the app's calls, then render the same sheet as PDF.
    await page.evaluate(() => {
      window.print = () => {
        document.documentElement.dataset.printCalls = String(Number(document.documentElement.dataset.printCalls ?? 0) + 1);
      };
    });
    const print = studio.getByRole("button", { name: "طباعة / حفظ PDF", exact: true }).last();
    for (let copy = 1; copy <= 2; copy++) {
      await print.click();
      await expect.poll(async () => (await audits()).rows.length, { timeout: 10_000 }).toBe(copy);
      await expect.poll(() => page.evaluate(() => Number(document.documentElement.dataset.printCalls ?? 0))).toBe(copy);
    }
    expect((await page.pdf({ format: "A4" })).subarray(0, 5).toString()).toBe("%PDF-");
    await studio.getByRole("button", { name: "Close", exact: true }).click();

    const source = page.waitForResponse(response => {
      const url = new URL(response.url());
      return url.pathname === `/api/patients/${patientId}/return-booking-context` &&
        url.searchParams.get("kind") === "ortho_case" && url.searchParams.get("sourceId") === String(caseId);
    });
    const catalogue = page.waitForResponse(response => new URL(response.url()).pathname === "/api/settings/appointment-services");
    await studio.getByRole("button", { name: "حجز موعد شدّة / متابعة", exact: true }).click();
    const catalogueResponse = await catalogue;
    expect(catalogueResponse.status()).toBe(200);
    expect((await catalogueResponse.json()).services).toContainEqual(expect.objectContaining({
      code: "ORTHO_FOLLOW_UP", specialty: "orthodontics", legacyType: "follow_up",
    }));
    const responsibility = await source;
    expect(responsibility.status()).toBe(200);
    expect(await responsibility.json()).toMatchObject({ ok: true, orthoCaseId: caseId, doctorId: journey.parties.doctor });
    await page.getByText(/الطبيب المسؤول الحالي:.*طبيب تقويم اختباري/).waitFor();
    const bookingDay = new Date();
    bookingDay.setUTCDate(bookingDay.getUTCDate() + 14);
    while (bookingDay.getUTCDay() !== 2) bookingDay.setUTCDate(bookingDay.getUTCDate() + 1);
    const date = bookingDay.toISOString().slice(0, 10);
    const dialog = page.getByRole("dialog");
    await dialog.locator('input[type="date"]').fill(date);
    await dialog.locator('input[type="time"]').fill("17:00");
    const booked = page.waitForResponse(response => new URL(response.url()).pathname === "/api/appointments" && response.request().method() === "POST");
    await dialog.getByRole("button", { name: "تأكيد الحجز", exact: true }).click();
    const booking = await booked;
    expect(booking.request().postDataJSON()).toMatchObject({ patientId, returnBookingSource: { kind: "ortho_case", id: caseId } });
    expect(booking.status()).toBe(201);
    expect((await journey.db.query(
      "SELECT a.doctor_id, a.appointment_type, s.code FROM appointments a JOIN appointment_services s ON s.id=a.service_id WHERE a.patient_id=$1 AND a.scheduled_date=$2 AND a.scheduled_time='17:00'",
      [patientId, date],
    )).rows).toEqual([{ doctor_id: journey.parties.doctor, appointment_type: "follow_up", code: "ORTHO_FOLLOW_UP" }]);


    const uploaded = await page.evaluate(async id => {
      const bytes = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+Ff9kAAAAASUVORK5CYII="), char => char.charCodeAt(0));
      const form = new FormData();
      form.set("title", "وسيط تقويم اختباري");
      form.set("file", new File([bytes], "synthetic.png", { type: "image/png" }));
      const response = await fetch(`/api/ortho/${id}/media`, { method: "POST", body: form });
      return { status: response.status, body: await response.json() };
    }, caseId);
    expect(uploaded.status).toBe(201);
    const { documentId } = uploaded.body;
    const media = `/api/documents/${documentId}`;
    const originalBase64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+Ff9kAAAAASUVORK5CYII=";
    for (const url of [media, media + "?download=1"]) {
      const original = await page.evaluate(async path => {
        const response = await fetch(path);
        const bytes = new Uint8Array(await response.arrayBuffer());
        return { status: response.status, base64: btoa(String.fromCharCode(...bytes)) };
      }, url);
      expect(original).toEqual({status:200,base64:originalBase64});
    }
    // The original document remains accessible from the familiar patient-file tab.
    await page.getByTestId("patient-tab-files").click();
    const documents = page.getByTestId("canonical-documents");
    await documents.locator("summary").click();
    await documents.getByText("وسيط تقويم اختباري", {exact:true}).waitFor();
    expect(await documents.locator(`a[href="${media}?download=1"]`).count()).toBe(1);
    const desk = await journey.login("desk");
    expect(desk.status).toBe(200);
    expect((await journey.api(media, desk.cookie)).status).toBe(403);
    expect((await journey.api(media + "?download=1", desk.cookie)).status).toBe(403);
    const deskContext = await journey.browser.newContext({viewport:{width:390,height:844},locale:"ar"});
    try {
      const deskPage = await deskContext.newPage();
      await journey.browserLogin(deskPage,"desk");
      const requests: string[] = [];
      deskPage.on("request", req => requests.push(new URL(req.url()).pathname));
      await deskPage.goto(`${journey.baseUrl}/patients/${patientId}?tab=files`);
      const deskProfile = deskPage.getByTestId("canonical-patient-profile");
      await deskProfile.getByRole("heading",{name:"ملف تقويم اصطناعي"}).waitFor();
      expect(await deskProfile.getByTestId("patient-tab-files").count()).toBe(0);
      expect(requests.some(path => /\/documents(?:\/|$)|\/ceph(?:\/|$)/.test(path))).toBe(false);
    } finally { await deskContext.close(); }
    expect((await journey.api(`/api/ortho/${caseId}/workspace`, desk.cookie)).status).toBe(403);
    const deniedPrint = await journey.api("/api/settings/ortho-privacy/audit-export", desk.cookie, {
      method: "POST", body: JSON.stringify({ caseId, format: "pdf", anonymized: false, approvedOnly: true }),
    });
    expect(deniedPrint.status).toBe(403);
    expect((await audits()).rows).toHaveLength(2);
    expect(await journey.ddlLog()).toEqual([]);
  } finally {
    await context.close();
  }
}, 90_000);

it.each([390, 1280])("opens a single wide unified workspace on the existing adjustment form at %ipx", async width => {
  const { patientId, caseId } = await syntheticCase("SYN-UNIFIED-ORTHO-" + width);
  const context = await journey.browser.newContext({ viewport: { width, height: 900 }, locale: "ar" });
  try {
    const page = await context.newPage();
    await journey.browserLogin(page, "owner");
    await page.goto(`${journey.baseUrl}/patients/${patientId}?orthoPreview=1&tab=treatment&sub=ortho&orthoCaseId=${caseId}`);
    const unit = page.getByTestId("unified-ortho-unit");
    const form = unit.getByTestId("orthocore-session-tightening-form");
    await form.waitFor();
    expect(await unit.getByRole("button", { name: "الشدّات والجلسات", exact: true }).getAttribute("aria-pressed")).toBe("true");
    expect(await page.getByTestId("canonical-orthocore-studio").count()).toBe(0);
    const fit = await form.evaluate(element => {
      const bounds = element.getBoundingClientRect();
      return bounds.left >= -1 && bounds.right <= window.innerWidth + 1 && bounds.width >= window.innerWidth * (window.innerWidth < 600 ? 0.65 : 0.50);
    });
    expect(fit).toBe(true);
    const count = await journey.db.query("SELECT COUNT(*)::int AS n FROM ortho_cases WHERE patient_id=$1", [patientId]);
    expect(count.rows[0].n).toBe(1);
    await page.goto(`${journey.baseUrl}/patients/${patientId}?orthoPreview=1&tab=ceph&orthoCaseId=${caseId}`);
    const analysis = page.getByTestId("unified-ortho-unit").getByRole("button", { name: "القياسات والتحليلات", exact: true });
    await expect.poll(() => analysis.getAttribute("aria-pressed")).toBe("true");
    expect(await page.getByTestId("canonical-ceph-create").count()).toBe(0);
    expect(await page.getByTestId("orthocore-session-tightening-form").count()).toBe(0);
  } finally { await context.close(); }
}, 90_000);

it("keeps same-stage tracing drafts and calibration on their own image across switches and reload", async () => {
  const { patientId, caseId } = await syntheticCase("SYN-CEPH-PAIR");
  const context = await journey.browser.newContext({ viewport: { width: 1440, height: 1000 }, locale: "ar" });
  const legacy = {
    id: "syn-legacy-unlinked", stage: "T0", version: 1, analysisType: "cephalometric", analysisSystem: "all",
    templateName: "SYN archived draft", normSource: "SYN", examiner: "SYN", createdAt: "2021-01-01T00:00:00.000Z",
    approvalStatus: "draft", calibrationValid: true, calibrationSource: "SYN archived", pixelsPerMm: 7,
    landmarks: { S: { x: 0.1, y: 0.1 }, N: { x: 0.2, y: 0.4 }, A: { x: 0.4, y: 0.8 } },
    landmarkCount: 3, metrics: [{ key: "SNA", value: null, unit: "deg", labelAr: "SYN", labelEn: "SYN" }],
  };
  await journey.db.query("INSERT INTO ortho_case_workspaces(case_id,patient_id,workspace_json) VALUES($1,$2,$3::jsonb)",
    [caseId, patientId, JSON.stringify({ analyses: [legacy] })]);
  const archived = async () => (await journey.db.query(
    "SELECT item FROM ortho_case_workspaces w, jsonb_array_elements(w.workspace_json->'analyses') item WHERE w.case_id=$1 AND item->>'id'=$2",
    [caseId, legacy.id])).rows[0]?.item;
  const summary = async () => (await journey.db.query(
    `SELECT ceph_calibrated AS calibrated, ceph_landmark_count AS marks, ceph_clinician_approved AS approved,
            ceph_approved_by AS first, ceph_second_approved_by AS second
       FROM ortho_case_workspaces WHERE case_id=$1`,
    [caseId])).rows[0];
  try {
    expect(await archived()).toEqual(legacy);
    const page = await context.newPage();
    await journey.browserLogin(page, "owner");
    const upload = (label: string) => page.evaluate(async ({ id, label }) => {
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 320;
      const ctx = canvas.getContext("2d")!;
      ctx.fillStyle = label === "SYN-A" ? "#224466" : "#885522";
      ctx.fillRect(0, 0, 320, 320);
      const blob = await new Promise<Blob>(resolve => canvas.toBlob(b => resolve(b!), "image/png"));
      const form = new FormData();
      form.set("file", new File([blob], label + ".png", { type: "image/png" }));
      form.set("kind", "ceph"); form.set("title", label); form.set("photoStage", "pre");
      const res = await fetch(`/api/ortho/${id}/media`, { method: "POST", body: form });
      return { status: res.status, id: "doc-" + (await res.json()).documentId };
    }, { id: caseId, label });
    const first = await upload("SYN-A"), second = await upload("SYN-B");
    expect(first.status).toBe(201); expect(second.status).toBe(201);
    expect(first.id).not.toBe(second.id);
    // A prior linked square-grid approval is history, not a starting point for fresh measurement.
    const square = { ...legacy, id: "syn-linked-square", linkedMediaId: first.id, templateName: "SYN legacy square",
      approvalStatus: "approved", approvedBy: "SYN old 1", secondaryApprovedBy: "SYN old 2" };
    await journey.db.query("UPDATE ortho_case_workspaces SET workspace_json=$2::jsonb WHERE case_id=$1",
      [caseId, JSON.stringify({ analyses: [legacy, square] })]);
    const url = `${journey.baseUrl}/patients/${patientId}?orthoPreview=1&tab=ceph&orthoCaseId=${caseId}`;
    await page.goto(url);
    const unit = page.getByTestId("unified-ortho-unit");
    const path = `/api/ortho/${caseId}/workspace`;
    const save = async () => {
      const [res] = await Promise.all([
        page.waitForResponse(r => new URL(r.url()).pathname === path && r.request().method() === "PUT"),
        unit.getByRole("button", { name: "حفظ مسودة", exact: true }).click(),
      ]);
      expect(res.status()).toBe(200);
      return (await res.json()).workspace;
    };
    const picker = unit.getByRole("combobox", { name: "صورة السيفالومتري", exact: true });
    const surface = unit.getByTestId("ceph-tracing-surface");
    const marked = () => unit.getByTitle("حذف المعلم", { exact: true }).count();
    const choose = async (id: string, name: string) => {
      await picker.selectOption(id);
      const raster = surface.getByRole("img", { name, exact: true });
      await raster.waitFor();
      await expect.poll(() => raster.evaluate(img => (img as HTMLImageElement).naturalWidth)).toBe(320);
      expect(await picker.inputValue()).toBe(id);
    };
    const mark = async (key: string, x: number, y: number) => {
      await unit.getByRole("button").filter({ has: page.getByText(key, { exact: true }) }).first().click();
      await surface.click({ position: { x, y } });
    };

    await choose(first.id, "SYN-A");
    expect(await marked()).toBe(0);
    expect(await unit.getByRole("button", { name: "تراكب T0" }).count()).toBe(0);
    await mark("S", 55, 90);
    await mark("N", 172, 85);
    await mark("A", 180, 153);
    expect(await marked()).toBe(3);
    // Begin, but do not finish, calibration on A. Its first reference point cannot follow B.
    await unit.getByRole("button", { name: "معايرة", exact: true }).click();
    await surface.click({ position: { x: 110, y: 183 } });
    await unit.getByRole("button", { name: "نقطتان (1/2)" }).waitFor();
    await choose(second.id, "SYN-B");
    expect(await marked()).toBe(0);
    await unit.getByRole("button", { name: "معايرة", exact: true }).waitFor();
    await mark("S", 60, 52);
    expect(await marked()).toBe(1);
    await choose(first.id, "SYN-A");
    expect(await marked()).toBe(3);
    // Finish an independent two-point calibration on A only. Do not assert clinical measurements.
    await unit.getByRole("button", { name: "معايرة", exact: true }).click();
    await surface.click({ position: { x: 110, y: 183 } });
    const [calibrated] = await Promise.all([
      page.waitForResponse(r => new URL(r.url()).pathname === path && r.request().method() === "PUT"),
      surface.click({ position: { x: 210, y: 183 } }),
    ]);
    expect(calibrated.status()).toBe(200);
    const calBanner = unit.getByText("المعايرة: معايرة نقطتين (30 مم)", { exact: true });
    await calBanner.waitFor();
    const beforeFirstSave = await summary();
    const savedA = await save();
    const afterA = await summary();
    const traceA = savedA.analyses[0];
    expect(traceA).toMatchObject({ linkedMediaId: first.id, stage: "T0", approvalStatus: "draft", landmarkCount: 3, calibrationValid: true });
    expect(traceA.pixelsPerMm).toBeGreaterThan(0);
    expect(await archived()).toEqual(legacy);
    await choose(second.id, "SYN-B");
    expect(await marked()).toBe(1);
    expect(await calBanner.count()).toBe(0);
    await unit.getByText("الصورة غير معايرة خطياً").waitFor();
    await mark("N", 196, 55);
    await mark("B", 149, 179);
    await mark("A", 153, 138);
    expect(await marked()).toBe(4);
    const savedB = await save();
    const afterB = await summary();
    expect(savedB.analyses[0]).toMatchObject({ linkedMediaId: second.id, stage: "T0", approvalStatus: "draft", landmarkCount: 4, calibrationValid: false });
    expect(savedB.analyses[1]).toEqual(traceA);
    expect(savedB.analyses[2]).toEqual(legacy);
    expect(savedB.analyses[3]).toEqual(square);
    const oldRow = await journey.db.query("SELECT workspace_json->'analyses'->3 AS entry FROM ortho_case_workspaces WHERE case_id=$1", [caseId]);
    expect(oldRow.rows[0].entry).toEqual(square);
    expect(await archived()).toEqual(legacy);
    await choose(first.id, "SYN-A");
    expect(await marked()).toBe(3);
    const afterSwitch = await summary();
    const blank = { calibrated: false, marks: 0, approved: false, first: null, second: null };
    expect(beforeFirstSave).toEqual(blank);
    expect(afterA).toEqual({ ...blank, calibrated: true, marks: 3 });
    expect(afterB).toEqual({ ...blank, marks: 4 });
    expect(afterSwitch).toEqual(afterB);
    const stagePicker = unit.getByRole("combobox").filter({ has: page.getByRole("option", { name: "T3", exact: true }) });
    await stagePicker.selectOption("T1");
    expect(await summary()).toEqual(afterB);
    await stagePicker.selectOption("T0");
    await unit.getByRole("button", { name: "القياسات اليدوية وبولتون", exact: true }).click();
    await unit.getByRole("button", { name: /السيفالومتري اليدوي \(16 قياساً\)/ }).click();
    await unit.getByRole("row").filter({ hasText: "زاوية SNA (وضع الفك العلوي)" }).getByRole("spinbutton").fill("81");
    const [manualSave] = await Promise.all([
      page.waitForResponse(r => new URL(r.url()).pathname === path && r.request().method() === "PUT"),
      unit.getByRole("button", { name: "حفظ قياسات السيفالومتري اليدوية (مسودة)", exact: true }).click(),
    ]);
    expect(manualSave.status()).toBe(200);
    const afterManual = (await manualSave.json()).workspace.analyses;
    expect(afterManual[0]).toMatchObject({ isManualEntry: true, approvalStatus: "draft" });
    expect(afterManual.slice(1)).toEqual(savedB.analyses);
    expect(await summary()).toEqual(afterB);
    await page.reload();
    await choose(second.id, "SYN-B");
    expect(await marked()).toBe(4);
    await choose(first.id, "SYN-A");
    expect(await marked()).toBe(3);
    await calBanner.waitFor();
    await unit.getByRole("button", { name: "المقارنة والسجل", exact: true }).click();
    await unit.getByText("SYN archived draft", { exact: true }).waitFor();
    await unit.getByText("SYN legacy square", { exact: true }).waitFor();
    await unit.getByText("دراسة أرشيفية للقراءة فقط:", {exact:false}).waitFor();
    await unit.getByText("سجل للقراءة فقط: لم تتطابق الصورة، ولم تُنقل النقاط أو المعايرة.", { exact: true }).waitFor();
    expect(await archived()).toEqual(legacy);
    const reader = await journey.browser.newContext({ viewport: { width: 390, height: 844 }, locale: "ar" });
    try {
      const mobile = await reader.newPage();
      let readerWrites = 0;
      mobile.on("request", req => {
        if (req.method() === "PUT" && new URL(req.url()).pathname === path) readerWrites++;
      });
      const savedBeforeReader = (await journey.db.query("SELECT workspace_json FROM ortho_case_workspaces WHERE case_id=$1", [caseId])).rows;
      await journey.browserLogin(mobile, "doctor");
      await mobile.goto(url);
      const mobileUnit = mobile.getByTestId("unified-ortho-unit");
      const mobilePicker = mobileUnit.getByRole("combobox", { name: "صورة السيفالومتري" });
      for (const [id, count] of [[first.id, 3], [second.id, 4], [first.id, 3]] as const) {
        await mobilePicker.selectOption(id);
        const image = mobileUnit.getByTestId("ceph-tracing-surface").getByRole("img", { name: id === first.id ? "SYN-A" : "SYN-B", exact: true });
        await expect.poll(() => image.evaluate(img => (img as HTMLImageElement).naturalWidth)).toBe(320);
        expect(await mobileUnit.getByText("المعايرة: معايرة نقطتين (30 مم)", { exact: true }).count()).toBe(id === first.id ? 1 : 0);
        expect(await mobileUnit.getByTitle("حذف المعلم", { exact: true }).count()).toBe(count);
        expect(await mobileUnit.getByTitle("حذف المعلم", { exact: true }).first().isDisabled()).toBe(true);
        expect(await mobileUnit.getByRole("button", { name: "حفظ مسودة", exact: true }).isDisabled()).toBe(true);
        await mobileUnit.getByTestId("ceph-tracing-surface").click({ position: { x: 5, y: 5 } });
        expect(await mobileUnit.getByTitle("حذف المعلم", { exact: true }).count()).toBe(count);
      }
      expect(readerWrites).toBe(0);
      expect((await journey.db.query("SELECT workspace_json FROM ortho_case_workspaces WHERE case_id=$1", [caseId])).rows).toEqual(savedBeforeReader);
      const doctorSession = await journey.login("doctor");
      expect((await journey.api(path, doctorSession.cookie, {
        method: "PUT", body: JSON.stringify({ command: "save_analysis" }),
      })).status).toBe(403);
      expect(Number.isInteger(journey.parties.photoDoctor)).toBe(true);
      const foreign = await syntheticCase("SYN-CEPH-PAIR-FOREIGN", journey.parties.photoDoctor!);
      // Out-of-scope records must be indistinguishable from missing records.
      expect((await journey.api(`/api/ortho/${foreign.caseId}/workspace`, doctorSession.cookie)).status).toBe(404);
    } finally { await reader.close(); }
  } finally { await context.close(); }
}, 90_000);

it.each([300, 600])("uses the exact synthetic 600×%i raster for angles and a horizontal ruler vs vertical segment", async height => {
  const { patientId, caseId } = await syntheticCase("SYN-RASTER-" + height);
  const context = await journey.browser.newContext({ viewport: { width: 1440, height: 1000 }, locale: "ar" });
  try {
    const page = await context.newPage();
    await journey.browserLogin(page, "owner");
    const upload = await page.evaluate(async ({ caseId, height }) => {
      const canvas = document.createElement("canvas");
      canvas.width = 600;
      canvas.height = height;
      const ctx = canvas.getContext("2d")!;
      ctx.fillStyle = "#254462";
      ctx.fillRect(0, 0, 600, height);
      const blob = await new Promise<Blob>(resolve => canvas.toBlob(b => resolve(b!), "image/png"));
      const form = new FormData();
      form.set("file", new File([blob], "synthetic.png", { type: "image/png" }));
      form.set("kind", "ceph"); form.set("title", "SYN-RASTER"); form.set("photoStage", "pre");
      const res = await fetch(`/api/ortho/${caseId}/media`, { method: "POST", body: form });
      return { status: res.status, id: "doc-" + (await res.json()).documentId };
    }, { caseId, height });
    expect(upload.status).toBe(201);
    await page.goto(`${journey.baseUrl}/patients/${patientId}?orthoPreview=1&tab=ceph&orthoCaseId=${caseId}`);
    const unit = page.getByTestId("unified-ortho-unit");
    const picker = unit.getByRole("combobox", { name: "صورة السيفالومتري" });
    const surface = unit.getByTestId("ceph-tracing-surface");
    const select = async () => {
      await picker.selectOption(upload.id);
      const image = surface.getByRole("img", { name: "SYN-RASTER" });
      await expect.poll(() => image.evaluate(el => [(el as HTMLImageElement).naturalWidth, (el as HTMLImageElement).naturalHeight])).toEqual([600, height]);
    };
    await select();
    const box = (await surface.boundingBox())!;
    expect(Math.abs(box.width / box.height - 600 / height)).toBeLessThan(.01);
    const put = () => page.waitForResponse(r => new URL(r.url()).pathname === `/api/ortho/${caseId}/workspace` && r.request().method() === "PUT");
    const position = async (x: number, y: number) => {
      await surface.scrollIntoViewIfNeeded();
      const box = (await surface.boundingBox())!;
      await page.mouse.click(box.x + box.width * x, box.y + box.height * y);
    };
    const place = async (key: string, x: number, y: number) => {
      await unit.getByRole("button").filter({ has: page.getByText(key, { exact: true }) }).first().click();
      await position(x, y);
    };
    await unit.getByRole("button", { name: "معايرة", exact: true }).click();
    await position(.2, .5);
    const [cal] = await Promise.all([put(), position(.4, .5)]);
    expect(cal.status()).toBe(200);
    await place("S", .2, .3);
    await place("N", .4, .3);
    await place("A", .6, .7);
    await place("Co", .6, .3);
    const preview = async () => Promise.all(["زاوية SNA (وضع الفك العلوي)", "الطول الفعال للفك العلوي Co-A"].map(async label =>
      parseFloat(await unit.locator("div[title]").filter({ has: page.getByText(label, {exact:true}) }).last().locator("span.text-sm.font-mono").first().innerText())));
    const initial = await preview();
    await unit.getByTitle("تكبير الصورة", { exact: true }).click();
    await page.setViewportSize({ width: 1280, height: 900 });
    expect(await preview()).toEqual(initial);
    const [saved] = await Promise.all([put(), unit.getByRole("button", {name:"حفظ مسودة", exact:true}).click()]);
    expect(saved.status()).toBe(200);
    const row = (await saved.json()).workspace.analyses[0];
    const persisted = (await journey.db.query("SELECT workspace_json->'analyses'->0 AS trace FROM ortho_case_workspaces WHERE case_id=$1", [caseId])).rows[0].trace;
    expect(persisted).toEqual(row);
    expect(row.linkedMediaId).toBe(upload.id);
    expect(row.cephRaster).toEqual({version: "original-pixels-v1", width: 600, height, caseId, mediaId: upload.id, stage:"T0"});
    expect(row.cephRuler.raster).toEqual(row.cephRaster);
    const values = ["SNA", "CO_A"].map(key => row.metrics.find((metric: {key:string}) => metric.key === key).value);
    expect(values).toEqual(initial);
    await page.reload();
    await select();
    expect(await preview()).toEqual(initial);
    expect(Math.abs(values[0] - (height === 300 ? 135 : 116.565))).toBeLessThan(1.5);
    expect(Math.abs(values[1] - (height === 300 ? 30 : 60))).toBeLessThan(1);
    expect(Math.abs(row.pixelsPerMm - 4)).toBeLessThan(.1);

    // A pre-dimensions document remains viewable with its saved study; no implicit square fallback.
    await journey.db.query("UPDATE patient_documents SET width=NULL, height=NULL WHERE patient_id=$1 AND ortho_case_id=$2 AND kind='ceph'", [patientId,caseId]);
    await page.reload();
    await select();
    await unit.getByText("القياس متوقف حتى تتطابق أبعاد الصورة الأصلية.", {exact:false}).waitFor();
    expect(await unit.getByRole("button", { name:"حفظ مسودة", exact:true }).isDisabled()).toBe(true);
    expect(await unit.getByRole("button", { name:"معايرة", exact:true }).isDisabled()).toBe(true);
    expect(await unit.getByTitle("حذف المعلم", { exact:true }).count()).toBe(0);
    expect((await journey.db.query("SELECT workspace_json->'analyses'->0 AS trace FROM ortho_case_workspaces WHERE case_id=$1", [caseId])).rows[0].trace).toEqual(row);
  } finally { await context.close(); }
}, 90_000);

it("keeps same-view photo drafts and calibration on the selected image", async () => {
  const { patientId, caseId } = await syntheticCase("SYN-PHOTO-PAIR", journey.parties.photoDoctor);
  const context = await journey.browser.newContext({ viewport: { width: 1440, height: 1000 }, locale: "ar" });
  const clinician = await journey.browser.newContext({ viewport: { width: 1280, height: 940 }, locale: "ar" });
  try {
    const owner = await context.newPage();
    await journey.browserLogin(owner, "owner");
    const upload = (label: string) => owner.evaluate(async ({ id, label }) => {
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 320;
      const ctx = canvas.getContext("2d")!;
      ctx.fillStyle = label === "SYN-A" ? "#224466" : "#885522";
      ctx.fillRect(0, 0, 320, 320);
      const blob = await new Promise<Blob>(resolve => canvas.toBlob(b => resolve(b!), "image/png"));
      const form = new FormData();
      form.set("file", new File([blob], label + ".png", { type: "image/png" }));
      form.set("kind", "photo"); form.set("photoView","smile"); form.set("title", label); form.set("photoStage", "pre");
      const res = await fetch(`/api/ortho/${id}/media`, { method: "POST", body: form });
      return { status: res.status, id: "doc-" + (await res.json()).documentId };
    }, { id: caseId, label });
    const first = await upload("SYN-A"), second = await upload("SYN-B");
    expect(first.status).toBe(201); expect(second.status).toBe(201);
    expect(first.id).not.toBe(second.id);
    const old = {
      id: "syn-duplicated-history", stage: "T0", version: 1, analysisType: "photo_analysis", photoViewMode: "smile",
      templateName: "SYN photo A history", normSource: "SYN", examiner: "SYN", createdAt: "2021-01-01T00:00:00.000Z",
      approvalStatus: "draft", calibrationValid: false, calibrationSource: "none", linkedMediaId: first.id,
      landmarks: { ChR: { x: 0.1, y: 0.1 }, ChL: { x: 0.2, y: 0.4 }, DentR: { x: 0.4, y: 0.8 }, DentL: { x: 0.7, y: 0.2 } },
      metrics: [{ key: "SYN", value: 4, unit: "%", labelAr: "SYN", labelEn: "SYN" }],
    };
    const oldB = { ...old, templateName: "SYN photo B history", linkedMediaId: second.id,
      approvalStatus: "approved", approvedBy: "SYN prior", approvedAt: old.createdAt };
    const unlinked = { ...old, id: "syn-unlinked", linkedMediaId: undefined, templateName: "SYN single history" };
    const history = [unlinked, old, oldB];
    await journey.db.query("INSERT INTO ortho_case_workspaces(case_id,patient_id,workspace_json) VALUES($1,$2,$3::jsonb)",
      [caseId, patientId, JSON.stringify({ analyses: history })]);
    const stored = async () => (await journey.db.query(
      "SELECT workspace_json->'analyses' AS rows FROM ortho_case_workspaces WHERE case_id=$1", [caseId])).rows[0].rows;
    expect(await stored()).toEqual(history);
    // Isolated fixture: a doctor who records measurements but cannot approve them.
    await journey.db.query(`INSERT INTO ortho_permission_rules
      (id,subject_type,subject_key,permission_key,effect,scope_type,scope_value,created_by,granted_by_is_owner)
      VALUES('SYN-PHOTO-RECORD','user',$1,'ortho.measurement.approve','deny','patient',$2,'SYN',true)`,
      [String(journey.ids.photoDoctor), String(patientId)]);
    const page = await clinician.newPage();
    await journey.browserLogin(page, "photoDoctor");
    const url = `${journey.baseUrl}/patients/${patientId}?orthoPreview=1&tab=ceph&orthoCaseId=${caseId}`;
    await page.goto(url);
    const unit = page.getByTestId("unified-ortho-unit");
    const path = `/api/ortho/${caseId}/workspace`;
    const save = async () => {
      const [res] = await Promise.all([
        page.waitForResponse(r => new URL(r.url()).pathname === path && r.request().method() === "PUT"),
        unit.getByRole("button", { name: "حفظ التحليل", exact: true }).click(),
      ]);
      expect(res.status()).toBe(200);
      return (await res.json()).workspace;
    };
    const openPhotos = (p: Page) => p.getByTestId("unified-ortho-unit")
      .getByRole("button", { name: "تحليل الصور السريرية", exact: true }).click();
    await openPhotos(page);
    const studio = page.getByTestId("photo-analysis-studio");
    const surface = studio.getByTestId("photo-analysis-surface");
    const choose = async (p: Page, id: string) => {
      const panel = p.getByTestId("photo-analysis-studio");
      const picker = panel.getByRole("combobox", { name: "صورة التحليل السريري" });
      await picker.selectOption(id);
      const canvas = panel.getByTestId("photo-analysis-surface");
      await canvas.getByRole("img", { name: id === first.id ? "SYN-A" : "SYN-B", exact: true }).waitFor();
      await canvas.locator("svg").waitFor();
      return canvas.locator("svg g.cursor-move").count();
    };
    const calibrate = studio.getByRole("button", { name: "معايرة عرض سن/مسافة" });
    const dot = (x: number, y: number) => surface.click({ position: { x, y } });
    const marked = () => surface.locator("svg g.cursor-move").count();
    expect(await choose(page, first.id)).toBe(0);
    await dot(45, 50); await dot(200, 58); await dot(76, 86); await dot(174, 90);
    expect(await marked()).toBe(4);
    await calibrate.click();
    await dot(50, 153);
    await studio.getByText("نقطتان (1/2)").waitFor();
    await studio.getByTitle("تكبير", { exact: true }).click();
    expect(await choose(page, second.id)).toBe(0);
    await studio.getByText("1.0×", { exact: true }).waitFor();
    await calibrate.waitFor();
    await dot(67, 94);
    expect(await choose(page, first.id)).toBe(4);
    await calibrate.click();
    await dot(52, 150);
    const [calibrated] = await Promise.all([
      page.waitForResponse(r => new URL(r.url()).pathname === path && r.request().method() === "PUT"),
      dot(162, 150),
    ]);
    expect(calibrated.status()).toBe(200);
    await studio.getByText("معايرة صورة (8.5 مم)", { exact: true }).waitFor();
    const savedA = (await save()).analyses;
    const traceA = savedA[0];
    expect(traceA).toMatchObject({ linkedMediaId: first.id, stage: "T0", photoViewMode: "smile", approvalStatus: "draft", calibrationValid: true });
    expect(traceA.approvedBy).toBeUndefined();
    expect(Object.keys(traceA.landmarks)).toHaveLength(4);
    expect(savedA.slice(1)).toEqual(history);
    expect(await stored()).toEqual(savedA);
    expect(await choose(page, second.id)).toBe(1);
    // Transient selection resets on return to B. Continue at the second point, not over the first.
    await studio.getByRole("button", { name: /ChL/ }).click();
    await dot(220, 79); await dot(95, 111); await dot(174, 118); await dot(134, 56);
    const savedB = (await save()).analyses;
    const traceB = savedB[0];
    expect(traceB).toMatchObject({ linkedMediaId: second.id, stage: "T0", photoViewMode: "smile", approvalStatus: "draft", calibrationValid: false });
    expect(traceB.approvedBy).toBeUndefined();
    expect(traceB.approvedAt).toBeUndefined();
    expect(traceB.landmarks.ChR).not.toEqual(traceA.landmarks.ChR);
    expect(Object.keys(traceB.landmarks)).toHaveLength(5);
    expect(savedB.slice(1)).toEqual(savedA);
    expect(await stored()).toEqual(savedB);
    expect(await choose(page, first.id)).toBe(4);
    await studio.getByRole("button", { name: "الوجه الأمامي", exact: true }).click();
    expect(await choose(page, first.id)).toBe(0);
    await studio.getByRole("button", { name: "الابتسامة", exact: true }).click();
    expect(await choose(page, first.id)).toBe(4);
    await page.reload();
    await openPhotos(page);
    expect(await choose(page, second.id)).toBe(5);
    expect(await choose(page, first.id)).toBe(4);
    await studio.getByText("معايرة صورة (8.5 مم)", { exact: true }).waitFor();
    await owner.setViewportSize({ width: 390, height: 844 });
    await owner.goto(url);
    await openPhotos(owner);
    expect(await choose(owner, first.id)).toBe(4);
    expect(await choose(owner, second.id)).toBe(5);
    expect(await choose(owner, first.id)).toBe(4);
    const ownerUnit = owner.getByTestId("unified-ortho-unit");
    await ownerUnit.getByRole("button", { name: "المقارنة والسجل", exact: true }).click();
    for (const entry of history) await ownerUnit.getByText(entry.templateName, { exact: true }).waitFor();
    expect(await ownerUnit.getByText("سجل للقراءة فقط: لم تتطابق الصورة، ولم تُنقل النقاط أو المعايرة.", { exact: true }).count()).toBe(3);
    expect(await stored()).toEqual(savedB);
  } finally { await clinician.close(); await context.close(); }
}, 90_000);

it("preserves hidden photo history on an own-scope doctor's ordinary Ceph draft save", async () => {
  const { patientId, caseId } = await syntheticCase("SYN-REDACTED-SNAPSHOT", journey.parties.photoDoctor);
  const context = await journey.browser.newContext({ viewport: { width: 1440, height: 1000 }, locale: "ar" });
  const physician = await journey.browser.newContext({ viewport: { width: 1280, height: 900 }, locale: "ar" });
  try {
    const owner = await context.newPage();
    await journey.browserLogin(owner, "owner");
    const upload = await owner.evaluate(async id => {
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 320;
      const blob = await new Promise<Blob>(resolve => canvas.toBlob(b => resolve(b!), "image/png"));
      const form = new FormData();
      form.set("file", new File([blob], "synthetic.png", { type: "image/png" }));
      form.set("kind", "ceph"); form.set("title", "SYN-CONTROL"); form.set("photoStage", "pre");
      const res = await fetch(`/api/ortho/${id}/media`, { method: "POST", body: form });
      return { status: res.status, id: "doc-" + (await res.json()).documentId };
    }, caseId);
    expect(upload.status).toBe(201);
    const entry = {
      id: "old-photo", stage: "T0", version: 1, analysisType: "photo_analysis", photoViewMode: "smile",
      templateName: "SYN hidden history", normSource: "SYN", examiner: "SYN", createdAt: "2021-01-01T00:00:00.000Z",
      approvalStatus: "approved", approvedBy: "SYN historical", calibrationValid: false, calibrationSource: "none",
      landmarks: { ChR: { x: 0.1, y: 0.1 } }, metrics: [],
    };
    await journey.db.query("INSERT INTO ortho_case_workspaces(case_id,patient_id,workspace_json) VALUES($1,$2,$3::jsonb)",
      [caseId, patientId, JSON.stringify({ analyses: [entry] })]);
    await journey.db.query(`INSERT INTO ortho_permission_rules
      (id,subject_type,subject_key,permission_key,effect,scope_type,scope_value,created_by,granted_by_is_owner)
      VALUES('SYN-PHOTO-HIDDEN','user',$1,'ortho.tab.photos','deny','patient',$2,'SYN',true)`,
      [String(journey.ids.photoDoctor), String(patientId)]);
    const page = await physician.newPage();
    await journey.browserLogin(page, "photoDoctor");
    const unit = page.getByTestId("unified-ortho-unit");
    const request = (method: string) => page.waitForResponse(r => new URL(r.url()).pathname === `/api/ortho/${caseId}/workspace`
      && r.request().method() === method);
    const [opened] = await Promise.all([request("GET"),
      page.goto(`${journey.baseUrl}/patients/${patientId}?orthoPreview=1&tab=ceph&orthoCaseId=${caseId}`)]);
    const initial = await opened.json();
    expect(initial.fieldMatrix.measurements_photo).toMatchObject({canRead: false, canWrite: false});
    expect(initial.fieldMatrix.measurements_ceph).toMatchObject({canRead: true, canWrite: true});
    expect(initial.workspace.analyses).toEqual([]);
    await unit.getByRole("combobox", { name: "صورة السيفالومتري" }).selectOption(upload.id);
    const surface = unit.getByTestId("ceph-tracing-surface");
    await expect.poll(() => surface.getByRole("img", {name: "SYN-CONTROL"}).evaluate(el => (el as HTMLImageElement).naturalWidth)).toBe(320);
    expect(await unit.getByRole("button", { name: "تحليل الصور السريرية", exact: true }).count()).toBe(0);
    for (const [key, x, y] of [["S", 55, 90], ["N", 172, 85], ["A", 180, 153]] as const) {
      await unit.getByRole("button").filter({ has: page.getByText(key, { exact: true }) }).first().click();
      await surface.click({ position: { x, y } });
    }
    const [res] = await Promise.all([request("PUT"), unit.getByRole("button", { name: "حفظ مسودة", exact: true }).click()]);
    expect(res.status()).toBe(200);
    const visible = (await res.json()).workspace.analyses;
    expect(visible).toHaveLength(1);
    expect(visible[0]).toMatchObject({ analysisType: "cephalometric", linkedMediaId: upload.id, approvalStatus: "draft" });
    const stored = (await journey.db.query("SELECT workspace_json->'analyses' AS rows FROM ortho_case_workspaces WHERE case_id=$1", [caseId])).rows[0].rows;
    expect(stored).toEqual([visible[0], entry]);
    const [reopened] = await Promise.all([request("GET"), page.reload()]);
    expect((await reopened.json()).workspace.analyses).toEqual(visible);
  } finally { await physician.close(); await context.close(); }
}, 90_000);


it.each([["owner", 1280], ["photoDoctor", 390]] as const)("keeps Manual Ceph distinct from tracing and stage-specific for %s", async (actor, width) => {
  const { patientId, caseId } = await syntheticCase("SYN-MANUAL-CEPH-" + width, journey.parties.photoDoctor);
  const context = await journey.browser.newContext({ viewport: { width, height: 850 }, locale: "ar" });
  const page = await context.newPage();
  try {
    await journey.browserLogin(page, "owner");
    const upload = (label: string) => page.evaluate(async ({ caseId, label }) => {
      const canvas = document.createElement("canvas");
      canvas.width = 600;
      canvas.height = 300;
      const context = canvas.getContext("2d")!;
      context.fillStyle = label === "SYN MANUAL A" ? "#224466" : "#885522";
      context.fillRect(0, 0, 600, 300);
      const blob = await new Promise<Blob>(resolve => canvas.toBlob(b => resolve(b!), "image/png"));
      const form = new FormData();
      form.set("file", new File([blob], label + ".png", { type: "image/png" }));
      form.set("kind", "ceph");
      form.set("title", label);
      form.set("photoStage", "pre");
      const response = await fetch(`/api/ortho/${caseId}/media`, { method: "POST", body: form });
      return { status: response.status, id: "doc-" + (await response.json()).documentId };
    }, { caseId, label });
    const first = await upload("SYN MANUAL A"), second = await upload("SYN MANUAL B");
    expect([first.status, second.status]).toEqual([201, 201]);

    const common = { version: 1, analysisType: "cephalometric", normSource: "SYN",
      examiner: "SYN", createdAt: "2021-01-01T00:00:00.000Z", calibrationValid: false,
      calibrationSource: "SYN", approvalStatus: "draft", landmarkCount: 0, landmarks: {} };
    const metric = (value: number, source: string) => ({ key: "SNA", value, unit: "deg", labelAr: "SYN", labelEn: "SYN", source });
    const manualRow = (id: string, stage: string, value: number) => ({
      ...common, id, stage, templateName: id, isManualEntry: true, analysisSystem: "manual",
      measurementSource: "manual_printout_entry", metrics: [metric(value, "manual_printout_entry")],
    });
    const historical = [
      { ...common, id: "archived-trace-a", stage: "T0", linkedMediaId: first.id, templateName: "SYN old approved trace",
        analysisSystem: "all", approvalStatus: "approved", approvedBy: "SYN doctor 1", approvedVersion: 1,
        secondaryApprovedBy: "SYN doctor 2", metrics: [metric(103, "SYN trace")] },
      { ...common, id: "archived-trace-b", stage: "T0", linkedMediaId: second.id, templateName: "SYN old trace draft",
        analysisSystem: "all", metrics: [metric(108, "SYN trace")] },
      manualRow("archived-manual-t1", "T1", 78),
      manualRow("archived-manual-t0", "T0", 81),
      { ...common, id: "archived-unlinked-t2", stage: "T2", templateName: "SYN unknown origin trace",
        analysisSystem: "all", metrics: [metric(91, "SYN trace")] },
    ];
    await journey.db.query("INSERT INTO ortho_case_workspaces(case_id,patient_id,workspace_json) VALUES($1,$2,$3::jsonb)",
      [caseId, patientId, JSON.stringify({ analyses: historical })]);
    const url = `${journey.baseUrl}/patients/${patientId}?orthoPreview=1&tab=ceph&orthoCaseId=${caseId}`;
    if (actor !== "owner") await journey.browserLogin(page, actor);
    await page.goto(url);
    const unit = page.getByTestId("unified-ortho-unit");
    const imagePicker = unit.getByRole("combobox", { name: "صورة السيفالومتري" });
    await imagePicker.selectOption(second.id);
    await unit.getByTestId("ceph-tracing-surface").getByRole("img", { name: "SYN MANUAL B", exact: true }).waitFor();
    const enterManual = async () => {
      await unit.getByRole("button", {name: "القياسات اليدوية وبولتون", exact: true}).click();
      await unit.getByRole("button", {name: /السيفالومتري اليدوي \(16 قياساً\)/}).click();
    };
    const stage = unit.getByRole("combobox").filter({ has: page.getByRole("option", {name: "T3", exact: true}) });
    const sna = unit.getByRole("row").filter({hasText: "زاوية SNA (وضع الفك العلوي)"}).getByRole("spinbutton");
    await enterManual();
    expect(await sna.inputValue()).toBe("81");
    await sna.fill("82");
    await stage.selectOption("T1");
    expect(await sna.inputValue()).toBe("78");
    await sna.fill("79");
    await stage.selectOption("T2");
    expect(await sna.inputValue()).toBe("");
    await stage.selectOption("T0");
    expect(await sna.inputValue()).toBe("82");
    await stage.selectOption("T1");
    expect(await sna.inputValue()).toBe("79");
    const [saved] = await Promise.all([
      page.waitForResponse(r => new URL(r.url()).pathname === `/api/ortho/${caseId}/workspace` && r.request().method() === "PUT"),
      unit.getByRole("button", {name: "حفظ قياسات السيفالومتري اليدوية (مسودة)", exact: true}).click(),
    ]);
    expect(saved.status()).toBe(200);
    const archived = (await journey.db.query("SELECT workspace_json->'analyses' AS analyses FROM ortho_case_workspaces WHERE case_id=$1", [caseId])).rows[0].analyses;
    expect(archived.slice(1)).toEqual(historical);
    const draft = archived[0];
    expect(draft).toMatchObject({ stage: "T1", approvalStatus: "draft", isManualEntry: true,
      measurementSource: "manual_printout_entry", calibrationValid: false, landmarkCount: 0 });
    expect(draft.linkedMediaId).toBeUndefined();
    expect(draft.approvedBy).toBeUndefined();
    expect(draft.metrics.find((m: {key: string}) => m.key === "SNA")?.value).toBe(79);
    await page.goto(url);
    await enterManual();
    expect(await sna.inputValue()).toBe("81");
    await stage.selectOption("T1");
    expect(await sna.inputValue()).toBe("79");
  } finally { await context.close(); }
}, 90_000);
