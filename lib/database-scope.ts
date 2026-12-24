type RailwayEnvironment = Readonly<Record<string, string | undefined>>;

/** بيانات المحاكي وحساباته لا تدخل قاعدة تشغيل فعلية. */
export function allowLocalDemoData(environment: RailwayEnvironment = process.env): boolean {
  return environment.USE_LOCAL_DB === "true" && environment.NODE_ENV !== "production" && !environment.RAILWAY_PROJECT_ID;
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

export type DatabaseProjectScope =
  | "local"
  | "correct-project"
  | "wrong-project";

export function databaseProjectScope(
  environment: RailwayEnvironment = process.env,
): DatabaseProjectScope {
  const currentProjectId = environment.RAILWAY_PROJECT_ID?.trim();

  // Local development and CI do not have Railway's runtime identity. Their
  // DATABASE_URL is supplied explicitly and is allowed to point at a disposable
  // test database.
  if (hasClaudeRehearsalMarker(environment)) return "wrong-project";
  if (!currentProjectId) return "local";

  return currentProjectId === AQLAN_CENTER_MINI_RAILWAY_PROJECT_ID
    ? "correct-project"
    : "wrong-project";
}

// A single disposable rehearsal, approved by the clinic owner. IDs are Railway's
// real platform identity; never set or spoof these variables. This exception
// authorizes only the newly provisioned private database, not any existing DB.
const CLAUDE_REHEARSAL_PROJECT = "b10feae8-07db-461b-b898-1f73c2714d57";
const CLAUDE_REHEARSAL_ENVIRONMENT = "2bf9b6b2-7837-42cf-bd35-6cecf9bac397";
const CLAUDE_REHEARSAL_SERVICE = "58cc25ef-67ba-41b7-ab97-e3d9a1e8e7ae";
const CLAUDE_REHEARSAL_DATABASE_HOST = "postgres-8e0p.railway.internal";

function hasClaudeRehearsalMarker(environment: RailwayEnvironment): boolean {
  return environment.RAILWAY_PROJECT_ID === CLAUDE_REHEARSAL_PROJECT
    || environment.RAILWAY_ENVIRONMENT_ID === CLAUDE_REHEARSAL_ENVIRONMENT
    || environment.RAILWAY_SERVICE_ID === CLAUDE_REHEARSAL_SERVICE;
}

function isClaudeRehearsal(environment: RailwayEnvironment): boolean {
  return environment.RAILWAY_PROJECT_ID === CLAUDE_REHEARSAL_PROJECT
    && environment.RAILWAY_ENVIRONMENT_ID === CLAUDE_REHEARSAL_ENVIRONMENT
    && environment.RAILWAY_SERVICE_ID === CLAUDE_REHEARSAL_SERVICE
    && environment.DATABASE_ENVIRONMENT === "staging";
}

function assertClaudeRehearsalDatabase(raw: string | undefined): string {
  if (!raw) throw new Error("Claude rehearsal: DATABASE_URL required.");
  let target: URL;
  try { target = new URL(raw); } catch { throw new Error("Claude rehearsal: invalid database URL."); }
  if ((target.protocol !== "postgres:" && target.protocol !== "postgresql:")
      || target.hostname !== CLAUDE_REHEARSAL_DATABASE_HOST
      || (target.port !== "" && target.port !== "5432")
      || target.pathname !== `/${AQLAN_CENTER_MINI_DATABASE_NAME}`
      || !target.username || !target.password || target.search || target.hash) {
    throw new Error("Claude rehearsal: database target is not the isolated approved service.");
  }
  return target.toString();
}

export function assertCorrectDatabaseProject(
  environment: RailwayEnvironment = process.env,
  purpose: "runtime" | "provision" = "runtime",
): void {
  const scope = databaseProjectScope(environment);
  if (scope === "wrong-project" && purpose === "runtime" && isClaudeRehearsal(environment)) {
    assertClaudeRehearsalDatabase(environment.DATABASE_URL);
    return;
  }
  if (scope === "wrong-project") {
    throw new Error(
      "تم إيقاف الاتصال بقاعدة البيانات: هذا الفرع يعمل فقط داخل مشروع Aqlan Center Mini على Railway.",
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

export function databaseUrlForProject(
  rawConnectionString: string,
  environment: RailwayEnvironment = process.env,
): string {
  if (databaseProjectScope(environment) === "local") {
    return rawConnectionString;
  }

  assertCorrectDatabaseProject(environment);
  if (isClaudeRehearsal(environment)) {
    const target = assertClaudeRehearsalDatabase(rawConnectionString);
    if (target !== assertClaudeRehearsalDatabase(environment.DATABASE_URL)) {
      throw new Error("Claude rehearsal: database URL differs from the configured isolated target.");
    }
    return target;
  }
  const target = new URL(rawConnectionString);
  if (target.protocol !== "postgres:" && target.protocol !== "postgresql:") {
    throw new Error("رابط قاعدة البيانات ليس رابط PostgreSQL صالحًا.");
  }
  target.pathname = `/${AQLAN_CENTER_MINI_DATABASE_NAME}`;
  removePgSslOverridesWhenUsingTrustedCa(target, environment);
  return target.toString();
}
