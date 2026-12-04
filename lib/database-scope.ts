type RailwayEnvironment = Readonly<Record<string, string | undefined>>;

/** Reference and demonstration fixtures are confined to local test storage. */
export function allowLocalSeed(environment: RailwayEnvironment = process.env): boolean {
  if (environment.SKIP_SEED === "true" || environment.NODE_ENV === "production"
    || environment.RAILWAY_PROJECT_ID || environment.RAILWAY_SERVICE_ID || environment.RAILWAY_ENVIRONMENT) return false;
  if (environment.NODE_ENV !== "test" && environment.ENABLE_LOCAL_SEED !== "true") return false;
  if (environment.USE_LOCAL_DB === "true") return true;
  const connection = [environment.DATABASE_URL, environment.POSTGRES_URL, environment.POSTGRES_PRISMA_URL,
    environment.POSTGRES_URL_NON_POOLING].find(value => value?.trim());
  if (!connection) return false;
  try {
    const target = new URL(connection);
    return ["postgres:", "postgresql:"].includes(target.protocol)
      && ["localhost", "127.0.0.1", "[::1]"].includes(target.hostname)
      && ![...target.searchParams.keys()].some(key => ["host", "hostaddr", "service"].includes(key));
  } catch { return false; }
}
export function allowLocalDemoData(environment: RailwayEnvironment = process.env): boolean {
  return environment.USE_LOCAL_DB === "true" && allowLocalSeed(environment);
}

/** Recognize the disposable build database independently of its generated password. */
export function isCiPlaceholderDatabase(value: string, environment: RailwayEnvironment = process.env): boolean {
  try {
    const url = new URL(value);
    const isolatedHttpFixture = url.pathname === "/aqlan_sec_http"
      && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)
      && environment.CI === "false" && Boolean(environment.SECURITY_HTTP_TEST_SEED)
      && !environment.RAILWAY_PROJECT_ID && !environment.RAILWAY_SERVICE_ID
      && !environment.RAILWAY_ENVIRONMENT
      && ![...url.searchParams.keys()].some(key => ["host", "hostaddr", "service"].includes(key));
    return url.pathname === "/aqlan_center_ci" || (url.username === "ci" && !isolatedHttpFixture);
  } catch { return false; }
}

/** Railway project that owns Aqlan Center Mini and its PostgreSQL service. */
export const AQLAN_CENTER_MINI_RAILWAY_PROJECT_ID =
  "7f3b5a7b-4508-4b7f-be3d-ad268fc5675a";

/**
 * Dedicated database for the rebuilt application inside Mini's PostgreSQL
 * service. The existing `railway` database remains untouched as a rollback
 * source until the owner approves the final cutover.
 */
export const AQLAN_CENTER_MINI_DATABASE_NAME = "aqlan_center_mini_v2";

/**
 * Dedicated experimental Railway project (`Aqlanf10/aqlan-center`) used to
 * validate candidate slices before adoption in Aqlan Center Mini.
 */
export const AQLAN_CENTER_STAGING_RAILWAY_PROJECT_ID =
  "69ad4134-ac96-4c4d-9cb1-17cfef5bb012";

/**
 * Dedicated logical database inside the experimental `aqlan-center` PostgreSQL
 * service so the legacy `railway` database remains untouched for rollback.
 */
export const AQLAN_CENTER_STAGING_DATABASE_NAME = "aqlan_center_staging_v2";

export type DatabaseProjectScope =
  | "local"
  | "correct-project"
  | "staging-project"
  | "wrong-project";

export function databaseProjectScope(
  environment: RailwayEnvironment = process.env,
): DatabaseProjectScope {
  const currentProjectId = environment.RAILWAY_PROJECT_ID?.trim();

  // Local development and CI do not have Railway's runtime identity. Their
  // DATABASE_URL is supplied explicitly and is allowed to point at a disposable
  // test database.
  if (!currentProjectId) return "local";

  if (currentProjectId === AQLAN_CENTER_MINI_RAILWAY_PROJECT_ID) {
    return "correct-project";
  }
  if (currentProjectId === AQLAN_CENTER_STAGING_RAILWAY_PROJECT_ID) {
    return "staging-project";
  }
  return "wrong-project";
}

export function effectiveDatabaseNameForProject(
  environment: RailwayEnvironment = process.env,
): string | null {
  const scope = databaseProjectScope(environment);
  if (scope === "correct-project") return AQLAN_CENTER_MINI_DATABASE_NAME;
  if (scope === "staging-project") return AQLAN_CENTER_STAGING_DATABASE_NAME;
  return null;
}

export function assertCorrectDatabaseProject(
  environment: RailwayEnvironment = process.env,
): void {
  const scope = databaseProjectScope(environment);
  if (scope === "wrong-project") {
    throw new Error(
      "تم إيقاف الاتصال بقاعدة البيانات: هذا الفرع يعمل فقط داخل مشروع Aqlan Center Mini أو مشروع التجارب المعتمد على Railway.",
    );
  }
}

function hasExplicitTrustedCa(environment: RailwayEnvironment): boolean {
  return Boolean(
    environment.PGSSL_ROOT_CERT_PEM?.trim()
    || environment.PGSSL_ROOT_CERT?.trim(),
  );
}

/**
 * node-postgres replaces an explicit `ssl` object when the connection URI itself
 * contains sslmode/sslcert/sslkey/sslrootcert. Inside the known Railway project,
 * once a trusted CA is configured, TLS policy must come from lib/db-tls.ts rather
 * than from URI query parameters. `sslmode=disable` is deliberately preserved so
 * the production TLS guard can reject it instead of silently stripping it.
 */
function removePgSslOverridesWhenUsingTrustedCa(
  target: URL,
  environment: RailwayEnvironment,
): void {
  if (!hasExplicitTrustedCa(environment)) return;

  const sslmode = target.searchParams.get("sslmode")?.toLowerCase();
  if (sslmode === "disable") return;

  target.searchParams.delete("sslmode");
  target.searchParams.delete("sslcert");
  target.searchParams.delete("sslkey");
  target.searchParams.delete("sslrootcert");
}

/** Default database name provisioned automatically by a Railway PostgreSQL service. */
export const RAILWAY_DEFAULT_SERVICE_DATABASE_NAME = "railway";

export function databaseUrlForProject(
  rawConnectionString: string,
  environment: RailwayEnvironment = process.env,
): string {
  if (databaseProjectScope(environment) === "local") {
    return rawConnectionString;
  }

  assertCorrectDatabaseProject(environment);
  const databaseName = effectiveDatabaseNameForProject(environment);
  if (!databaseName) {
    throw new Error("تعذّر تحديد قاعدة البيانات المخصصة لهذا المشروع.");
  }
  let target: URL;
  try {
    target = new URL(rawConnectionString);
  } catch {
    // Do not surface Node's raw Invalid URL error (`error.input`), which would
    // expose credentials embedded in the connection string.
    throw new Error("رابط قاعدة البيانات ليس رابط PostgreSQL صالحًا.");
  }
  if (target.protocol !== "postgres:" && target.protocol !== "postgresql:") {
    throw new Error("رابط قاعدة البيانات ليس رابط PostgreSQL صالحًا.");
  }
  let rawDatabaseName = "";
  try {
    rawDatabaseName = decodeURIComponent(target.pathname.replace(/^\/+/, ""));
  } catch {
    throw new Error("اسم قاعدة البيانات في الرابط غير صالح.");
  }
  // Fail-closed cross-project guard: inside Railway, only the service default
  // (`railway`) or this project's own logical database is an authorized input.
  // A staging runtime given `/aqlan_center_mini_v2` (or Mini given staging) is
  // rejected before any connection or write can occur.
  if (
    !rawDatabaseName
    || (rawDatabaseName !== RAILWAY_DEFAULT_SERVICE_DATABASE_NAME
      && rawDatabaseName !== databaseName)
  ) {
    throw new Error(
      "رابط قاعدة البيانات غير معتمد لهذا المشروع على Railway — يُرفض أي رابط يشير إلى قاعدة مشروع آخر أو قاعدة غير مصرح بها.",
    );
  }
  target.pathname = `/${databaseName}`;
  removePgSslOverridesWhenUsingTrustedCa(target, environment);
  return target.toString();
}
