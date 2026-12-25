/**
 * M2 slice 75 — canonical patient documents and X-rays, built application, owned
 * database, server and storage. Synthetic data only.
 *
 * - HTTP: multipart upload under clinical.xrays.upload with a request key (a repeat keeps
 *   one document), download with no-store/nosniff, outside the scope 404, a forged
 *   signature 400 with no file, hide needs patients.documents.delete.
 * - Browser: the canonical patient file reads nothing until the documents section is
 *   opened, then lists the X-ray; no failed API call; no DDL.
 */
import { afterAll, beforeAll, expect, it } from "vitest";
import { openCanonicalJourney, type CanonicalJourney } from "./_canonical-journey-harness";

const ARABIC = /[؀-ۿ]/;
const ACCOUNTS = {
  owner: { username: "canon-doc-owner", role: "admin", display: "المالك التجريبي" },
  doctor: { username: "canon-doc-doc", role: "doctor", display: "د. أشعة تجريبي", doctor: true, patientScope: "own",
    grants: { "clinical.xrays.view": true, "clinical.xrays.upload": true } },
  desk: { username: "canon-doc-desk", role: "reception", display: "استقبال", patientScope: "all" },
  uploader: { username: "canon-doc-upload", role: "reception", display: "موظف رفع الأشعة", patientScope: "all",
    grants: { "clinical.xrays.upload": true } },
  viewer: { username: "canon-doc-view", role: "reception", display: "مطّلع", patientScope: "all",
    grants: { "clinical.xrays.view": true } },
} as const;
type Key = keyof typeof ACCOUNTS;
let journey: CanonicalJourney<Key>;
const ids = { mine: 0, other: 0, document: 0 };
const PNG = Buffer.from("89504e470d0a1a0a0000000d4948445200000001000000010806000000" + "1f15c489" + "0000000d49444154789c626001000000050001a5f645400000000049454e44ae426082", "hex");
function upload(patientId: number, cookie: string, fields: Record<string, string>, bytes: Buffer = PNG) {
  const form = new FormData();
  form.set("file", new File([new Uint8Array(bytes)], "syn.png", { type: "image/png" }));
  for (const [key, value] of Object.entries(fields)) form.set(key, value);
  return fetch(`${journey.baseUrl}/api/patients/${patientId}/documents`, { method: "POST", body: form, headers: { cookie, Origin: journey.baseUrl }, redirect: "manual" });
}

beforeAll(async () => {
  journey = await openCanonicalJourney({
    portOffset: 126, accounts: ACCOUNTS, ownerKey: "owner",
    async seed(db, _ids, parties) {
      ids.mine = (await db.query<{ id: number }>("INSERT INTO patients(patient_number,full_name,phone,primary_doctor_id) VALUES ('SYN-DJ-1','مريض الأشعة التجريبي','0500000931',$1) RETURNING id", [parties.doctor!])).rows[0].id;
      ids.other = (await db.query<{ id: number }>("INSERT INTO patients(patient_number,full_name,phone) VALUES ('SYN-DJ-2','مريض بعيد','0500000932') RETURNING id")).rows[0].id;
    },
  });
}, 300_000);
afterAll(async () => { await journey?.close(); }, 60_000);

it("HTTP: upload by request key, download, scope, forged signature and the hide grant", async () => {
  const doctor = await journey.login("doctor");
  const fields = { kind: "xray", title: "أشعة بانورامية اصطناعية", requestKey: "journey-document-key-0001" };
  const first = await upload(ids.mine, doctor.cookie, fields);
  expect(first.status).toBe(201);
  const stored = await first.json();
  ids.document = stored.id;
  expect(JSON.stringify(stored)).not.toMatch(/storage_?key/i);
  expect(await (await upload(ids.mine, doctor.cookie, fields)).json()).toMatchObject({ id: ids.document, replayed: true });
  expect((await journey.db.query("SELECT count(*)::int AS n FROM patient_documents WHERE patient_id=$1", [ids.mine])).rows[0].n).toBe(1);

  const file = await journey.api(`/api/documents/${ids.document}`, doctor.cookie);
  expect(file.status).toBe(200);
  expect(file.headers.get("cache-control")).toContain("no-store");
  expect(file.headers.get("x-content-type-options")).toBe("nosniff");
  expect(Buffer.from(await file.arrayBuffer()).equals(PNG)).toBe(true);

  expect((await upload(ids.other, doctor.cookie, { kind: "xray" })).status).toBe(404);
  const forged = await upload(ids.mine, doctor.cookie, { kind: "xray" }, Buffer.from("MZ not an image"));
  expect(forged.status).toBe(400);
  expect((await forged.json()).message).toMatch(ARABIC);
  expect((await journey.db.query("SELECT count(*)::int AS n FROM patient_documents WHERE patient_id=$1", [ids.mine])).rows[0].n).toBe(1);

  const viewer = await journey.login("viewer");
  const hide = await journey.api(`/api/documents/${ids.document}`, viewer.cookie, { method: "DELETE", body: JSON.stringify({ note: "مكرر" }) });
  expect(hide.status).toBe(403);
  expect((await hide.json()).message).toMatch(ARABIC);
  expect(await journey.ddlLog()).toEqual([]);
});

it("browser: the canonical patient file lists the X-ray", async () => {
  const context = await journey.browser.newContext({ viewport: { width: 390, height: 844 }, locale: "ar", timezoneId: "Asia/Aden" });
  const page = await context.newPage();
  await journey.browserLogin(page, "viewer");
  const failures: string[] = [];
  page.on("response", response => { const path = new URL(response.url()).pathname; if (path.startsWith("/api/") && response.status() >= 400) failures.push(`${response.status()} ${path}`); });
  const documentCalls: string[] = [];
  page.on("request", request => { const path = new URL(request.url()).pathname; if (path.includes("/documents")) documentCalls.push(path); });
  await page.goto(`${journey.baseUrl}/patients/${ids.mine}?tab=files`);
  const section = page.getByTestId("canonical-documents");
  await section.waitFor();
  // Nothing (no list, no image) is read until the section is opened.
  expect(documentCalls).toEqual([]);
  await section.locator("summary").click();
  await section.getByText("أشعة بانورامية اصطناعية").first().waitFor();
  expect(failures).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
  await context.close();
  expect(await journey.ddlLog()).toEqual([]);
});

it("browser: saves a presentation copy without rewriting the X-ray or granting reception access", async () => {
  const context = await journey.browser.newContext({ viewport: { width: 390, height: 844 }, locale: "ar", timezoneId: "Asia/Aden" });
  try {
    const page = await context.newPage();
    const pngB64 = await page.evaluate(() => {
      const canvas = document.createElement("canvas");
      canvas.width = 64;
      canvas.height = 64;
      const ctx = canvas.getContext("2d")!;
      ctx.fillStyle = "#5a6671";
      ctx.fillRect(0, 0, 64, 64);
      ctx.fillStyle = "#ddd";
      ctx.fillRect(8, 16, 18, 26);
      return canvas.toDataURL("image/png").split(",")[1];
    });
    const bytes = Buffer.from(pngB64, "base64");
    const owner = await journey.login("owner");
    const title = "أشعة تحرير اصطناعية";
    const first = await upload(ids.mine, owner.cookie, {
      kind: "xray", title, requestKey: "journey-document-editor-0100",
    }, bytes);
    expect(first.status).toBe(201);
    const originalId: number = (await first.json()).id;
    await journey.browserLogin(page, "owner");
    await page.goto(`${journey.baseUrl}/patients/${ids.mine}?tab=files`);
    const section = page.getByTestId("canonical-documents");
    await section.locator("summary").click();
    await section.getByText(title, { exact: true }).first().waitFor();
    const card = section.locator("li").filter({ hasText: title });
    // The title contains تحرير too; select the exact editor action, not the preview.
    await card.getByRole("button", { name: /^(?:✏️\s*)?تحرير$/ }).click();
    const save = page.getByRole("button", { name: "حفظ كنسخة مشتقة" });
    await save.waitFor();
    const [saved] = await Promise.all([
      page.waitForResponse(r => r.request().method() === "POST" && new URL(r.url()).pathname === `/api/patients/${ids.mine}/documents`),
      save.click(),
    ]);
    expect(saved.status()).toBe(201);
    const copyId: number = (await saved.json()).id;
    expect(copyId).not.toBe(originalId);
    await section.getByText(`${title} (نسخة معدلة)`, { exact: true }).first().waitFor();
    const copy = (await journey.db.query("SELECT kind, photo_stage, photo_view, ortho_case_id FROM patient_documents WHERE id = $1", [copyId])).rows[0];
    expect(copy).toEqual({ kind: "photo", photo_stage: null, photo_view: "edited_copy", ortho_case_id: null });
    const original = await journey.api(`/api/documents/${originalId}`, owner.cookie);
    expect(Buffer.from(await original.arrayBuffer()).equals(bytes)).toBe(true);
    const desk = await journey.login("desk");
    expect((await journey.api(`/api/documents/${copyId}`, desk.cookie)).status).toBe(403);
    expect(await journey.ddlLog()).toEqual([]);
  } finally {
    await context.close();
  }
});

it("browser: reception uploads an external X-ray without seeing a photo; owner retains both documents", async () => {
  const doctor = await journey.login("doctor");
  const photo = await upload(ids.mine, doctor.cookie, { kind: "photo", title: "صورة العيادة التجريبية", requestKey: "journey-desk-portrait-0001" });
  expect(photo.status).toBe(201);
  for (const role of ["uploader", "viewer", "owner"] as const) {
    const context = await journey.browser.newContext({ viewport: { width: 390, height: 844 } });
    try {
      const page = await context.newPage();
      await journey.browserLogin(page, role);
      await page.goto(journey.baseUrl + "/patients/" + ids.mine + "?tab=files");
      const section = page.getByTestId("canonical-documents");
      await section.locator("summary").click();
      if (role === "uploader") {
        await section.locator("#document-file").waitFor({ state: "attached" });
        expect(await section.locator("#document-camera, option[value=photo]").count()).toBe(0);
        await section.getByLabel("نوع المستند").selectOption("xray");
        await section.getByLabel("وصف المستند").fill("أشعة خارجية اصطناعية");
        await section.locator("#document-file").setInputFiles({ name: "external.png", mimeType: "image/png", buffer: PNG });
        await section.getByRole("button", {name: "ارفع", exact: true}).click();
        await section.getByText("حُفظ المستند في ملف المريض.").waitFor({ timeout: 8000 });
      } else {
        await section.getByText("أشعة خارجية اصطناعية").first().waitFor({ timeout: 8000 });
      }
      expect(await section.getByText("صورة العيادة التجريبية").count() > 0).toBe(role === "owner");
    } finally { await context.close(); }
  }
}, 90_000);

it("browser: patient-specific previews read one scoped dossier and stored consent; no clinical shortcut at reception", async () => {
  const fixture = await journey.login("doctor");
  const uploaded = await upload(ids.mine, fixture.cookie, {
    title: "إقرار وهمي للاختبار", kind: "consent", requestKey: "synthetic-consent-history-0001",
    note: JSON.stringify({ templateId: "synthetic-only", procedureName: "اختبار فقط", title: "إقرار وهمي للاختبار",
      signatoryName: "TEST-NOT-A-SIGNATURE", signatoryRelation: "self" }),
  }, Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64"));
  expect(uploaded.status).toBe(201);
  const id = (await uploaded.json()).id;
  for (const role of ["viewer", "doctor", "owner"] as const) {
    const context = await journey.browser.newContext({ viewport: { width: role === "owner" ? 1280 : 390, height: 864 } });
    try {
      const page = await context.newPage();
      page.setDefaultTimeout(10_000);
      await journey.browserLogin(page, role);
      const writes: string[] = [];
      const bytes: string[] = [];
      context.on("request", request => {
        const url = new URL(request.url());
        if (!["GET", "HEAD"].includes(request.method()) || url.origin !== journey.baseUrl) writes.push(url.pathname);
        if (url.pathname.startsWith("/api/documents/")) bytes.push(url.pathname);
      });
      await page.goto(journey.baseUrl + "/patients/" + ids.mine);
      const file = page.getByTestId("canonical-patient-profile");
      await file.getByTestId("patient-tab-summary").waitFor();
      const dossier = file.getByRole("link", { name: /الملف الشامل/ });
      const consent = file.getByRole("button", { name: "إقرارات الموافقة" });
      const care = file.getByRole("button", { name: "إرشادات العناية بعد العلاج" });
      if (role === "viewer") {
        expect(await dossier.or(consent).or(care).count()).toBe(0);
        expect(bytes).toEqual([]);
        continue;
      }
      const open = async (link: typeof dossier, expected: string) => {
        const [view] = await Promise.all([context.waitForEvent("page", { timeout: 10_000 }), link.click()]);
        await view.waitForLoadState("domcontentloaded");
        expect(view.url()).toBe(journey.baseUrl + expected);
        return view;
      };
      const summary = await open(dossier, "/print/dossier/" + ids.mine);
      await summary.getByTestId("patient-dossier-scope").waitFor({ timeout: 8000 });
      expect(await summary.locator("body").innerText()).toContain("SYN-DJ-1");
      if (role === "doctor") expect(await summary.locator("body").innerText()).not.toContain("إجمالي الفواتير");
      await summary.close();
      await consent.click();
      const section = file.getByRole("region", { name: "إقرارات الموافقة" });
      const saved = section.getByRole("link", { name: "معاينة الإقرار المحفوظ #" + id });
      await saved.waitFor();
      expect(bytes).toEqual([]);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
      const signed = await open(saved, "/print/consent/" + ids.mine + "?docId=" + id);
      const record = signed.locator('[data-consent-mode="signed"]');
      await record.locator("[data-no-snapshot]").waitFor({ timeout: 8000 });
      expect(await record.innerText()).toContain("TEST-NOT-A-SIGNATURE");
      const marker = record.locator("[data-signature-img]");
      expect(await marker.getAttribute("src")).toBe("/api/documents/" + id);
      await marker.evaluate((image: HTMLImageElement) => image.decode());
      expect(bytes).toEqual(["/api/documents/" + id]);
      await signed.close();
      await section.getByRole("combobox").selectOption("surgical_extraction");
      const blank = await open(section.getByRole("link", { name: "معاينة النموذج غير الموقّع" }),
        "/print/consent/" + ids.mine + "?templateId=surgical_extraction");
      await blank.locator('[data-consent-mode="blank"]').waitFor({ timeout: 8000 });
      expect(await blank.locator("[data-signature-img]").count()).toBe(0);
      await blank.close();
      await consent.click();
      await care.click();
      const modal = page.getByRole("dialog", { name: "إرشادات العناية بعد العلاج" });
      expect(await modal.getByRole("link").count()).toBe(0);
      expect(await modal.getByRole("button", { name: /واتساب/ }).count()).toBe(0);
      expect(await modal.locator("textarea").count()).toBe(0);
      await modal.getByRole("button", { name: /معالجة جذور الأسنان/ }).click();
      const card = await open(modal.getByRole("link", { name: /معاينة كرت العناية/ }), "/print/post-op/" + ids.mine + "?templateId=endodontics");
      await card.getByText(/كود الإجراء: endodontics/).first().waitFor({ timeout: 8000 });
      const handout = await card.locator("body").innerText();
      expect(handout).toContain("أُعدّت البطاقة عبر نظام المركز");
      expect(handout).not.toContain(ACCOUNTS[role].username);
      expect(handout).not.toContain("الطبيب المعالج");
      await card.close();
      expect(writes).toEqual([]);
    } finally { await context.close(); }
  }
}, 90_000);
