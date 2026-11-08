#!/usr/bin/env node
import "./load-env.mjs";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

/**
 * نسخة احتياطية من قاعدة البيانات.
 *
 * هذا ليس تحسينًا يُؤجَّل: بيانات عيادة موجودة في مكان واحد فقط مقامرة. المنصة قد
 * تُغلق الحساب لتأخّر دفعة، وقد يُحذف مشروع بالخطأ، وقد يُفسد خللٌ في ترقية قاعدةً
 * سليمة — وفي الحالات الثلاث لا يفيد أن تكون المنصة «موثوقة».
 *
 * والصيغة `custom` لا نصًّا عاديًا: مضغوطة، وتسمح باستعادة **جدول واحد** عند الحاجة
 * بدل استعادة كل شيء فوق قاعدة تعمل — وهو الفرق بين إصلاح خطأ وإيقاف يوم عمل.
 *
 *   الاستعمال:  DATABASE_URL=... node scripts/backup.mjs [مجلد]
 *   الاستعادة:  pg_restore --clean --if-exists -d "$DATABASE_URL" الملف.dump
 */

const rawUrl = (process.env.DATABASE_URL ?? process.env.POSTGRES_URL ?? "").trim();
if (!rawUrl) {
  console.error("خطأ: DATABASE_URL غير مضبوط.");
  process.exit(1);
}

function resolveScopedBackupUrl(raw, env = process.env) {
  const projectId = env.RAILWAY_PROJECT_ID?.trim();
  if (!projectId) return raw;
  const projectDatabases = {
    "7f3b5a7b-4508-4b7f-be3d-ad268fc5675a": "aqlan_center_mini_v2",
    "69ad4134-ac96-4c4d-9cb1-17cfef5bb012": "aqlan_center_staging_v2",
  };
  const databaseName = projectDatabases[projectId];
  if (!databaseName) {
    throw new Error("تم إيقاف النسخ الاحتياطي: هوية مشروع Railway غير معتمدة.");
  }
  let target;
  try { target = new URL(raw); } catch {
    throw new Error("رابط قاعدة البيانات ليس رابط PostgreSQL صالحًا.");
  }
  if (target.protocol !== "postgres:" && target.protocol !== "postgresql:") {
    throw new Error("رابط قاعدة البيانات ليس رابط PostgreSQL صالحًا.");
  }
  const rawDb = decodeURIComponent(target.pathname.replace(/^\/+/, ""));
  if (!rawDb || (rawDb !== "railway" && rawDb !== databaseName)) {
    throw new Error("رابط قاعدة البيانات غير معتمد لهذا المشروع على Railway.");
  }
  target.pathname = `/${databaseName}`;
  return target.toString();
}

let url;
try {
  url = resolveScopedBackupUrl(rawUrl, process.env);
} catch (error) {
  console.error(`خطأ: ${error instanceof Error ? error.message : "رفض نطاق قاعدة البيانات."}`);
  process.exit(1);
}

const outputDir = resolve(process.argv[2] ?? "backups");
mkdirSync(outputDir, { recursive: true });

// التاريخ بتوقيت العيادة لا بتوقيت الخادم: نسخةٌ مؤرّخة بيوم غير اليوم الذي أُخذت
// فيه فعلًا تُربك من يبحث عنها بعد شهور — واليمن UTC+3 فالفرق يقع كل ليلة.
const timeZone = process.env.CLINIC_TIME_ZONE || "Asia/Aden";
const now = new Date();
const parts = new Intl.DateTimeFormat("en-CA", {
  timeZone, year: "numeric", month: "2-digit", day: "2-digit",
  hour: "2-digit", minute: "2-digit", hour12: false,
}).formatToParts(now).reduce((all, part) => ({ ...all, [part.type]: part.value }), {});
const stamp = `${parts.year}-${parts.month}-${parts.day}_${parts.hour}${parts.minute}`;
const target = resolve(outputDir, `aqlan-center-${stamp}.dump`);

const childEnv = { ...process.env };
let tempCaDir = null;
const parsedBackupUrl = new URL(url);
const isLocalBackupHost = ["localhost", "127.0.0.1", "::1", "[::1]"].includes(parsedBackupUrl.hostname.toLowerCase());
if (!isLocalBackupHost) {
  const inlineCa = process.env.PGSSL_ROOT_CERT_PEM?.trim();
  const caPath = process.env.PGSSL_ROOT_CERT?.trim();
  if (inlineCa) {
    if (!inlineCa.startsWith("-----BEGIN CERTIFICATE-----") || !inlineCa.endsWith("-----END CERTIFICATE-----")) {
      console.error("خطأ: PGSSL_ROOT_CERT_PEM غير صالح.");
      process.exit(1);
    }
    tempCaDir = mkdtempSync(join(tmpdir(), "aqlan-pgdump-ca-"));
    const tempCaFile = join(tempCaDir, "root.crt");
    writeFileSync(tempCaFile, `${inlineCa}\n`, { mode: 0o600 });
    childEnv.PGSSLROOTCERT = tempCaFile;
    childEnv.PGSSLMODE = "verify-full";
  } else if (caPath) {
    childEnv.PGSSLROOTCERT = caPath;
    childEnv.PGSSLMODE = "verify-full";
  }
}
const cleanupTempCa = () => {
  if (tempCaDir) {
    try { rmSync(tempCaDir, { recursive: true, force: true }); } catch {}
    tempCaDir = null;
  }
};

const child = spawn(
  "pg_dump",
  ["--format=custom", "--no-owner", "--no-privileges", "--file", target, url],
  { stdio: ["ignore", "inherit", "inherit"], env: childEnv },
);

child.on("error", (error) => {
  cleanupTempCa();
  console.error(
    error.code === "ENOENT"
      ? "خطأ: الأمر pg_dump غير مثبّت على هذا الجهاز. ثبّت postgresql-client أولًا."
      : `خطأ: ${error.message}`,
  );
  process.exit(1);
});

child.on("close", (code) => {
  cleanupTempCa();
  if (code !== 0) {
    console.error(`فشل pg_dump برمز ${code}. لم تُكتب نسخة صالحة.`);
    process.exit(code ?? 1);
  }
  // حجم صفر يعني ملفًا فارغًا يبدو نسخة وليس نسخة — وهو أخطر من فشلٍ ظاهر.
  const size = statSync(target).size;
  if (size === 0) {
    console.error("فشل: النسخة فارغة.");
    process.exit(1);
  }
  console.log(`تمت النسخة: ${target}`);
  console.log(`الحجم: ${(size / 1024).toFixed(1)} كيلوبايت`);
});
