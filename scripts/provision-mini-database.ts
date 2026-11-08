import { Client } from "pg";

import {
  AQLAN_CENTER_MINI_DATABASE_NAME,
  assertCorrectDatabaseProject,
  effectiveDatabaseNameForProject,
} from "../lib/database-scope";
import {
  ensureSchema,
  getPool,
  rawConnectionStringFromEnv,
} from "../lib/db";
import { pgTlsClientConfig } from "../lib/db-tls";

async function main(): Promise<void> {
  assertCorrectDatabaseProject();

  const configuredConnectionString = rawConnectionStringFromEnv();
  if (!configuredConnectionString) {
    throw new Error("DATABASE_URL غير مضبوط.");
  }
  const tunnelPort = process.env.RAILWAY_DB_TUNNEL_PORT?.trim();
  const adminUrl = new URL(configuredConnectionString);
  let tunnelServername: string | undefined;
  if (tunnelPort) {
    if (!/^\d{2,5}$/.test(tunnelPort)) {
      throw new Error("RAILWAY_DB_TUNNEL_PORT غير صالح.");
    }
    tunnelServername = adminUrl.hostname;
    adminUrl.hostname = "127.0.0.1";
    adminUrl.port = tunnelPort;
  }
  const adminTls = pgTlsClientConfig(adminUrl.toString(), {
    servername: tunnelServername,
  });
  process.env.DATABASE_URL = adminTls.connectionString;
  const targetDatabaseName = effectiveDatabaseNameForProject(process.env) ?? AQLAN_CENTER_MINI_DATABASE_NAME;
  if (!/^[a-z][a-z0-9_]*$/.test(targetDatabaseName)) {
    throw new Error("اسم قاعدة البيانات المخصصة غير آمن.");
  }

  const admin = new Client({
    connectionString: adminTls.connectionString,
    ssl: adminTls.ssl,
  });

  await admin.connect();
  try {
    const existing = await admin.query<{ exists: boolean }>(
      "SELECT EXISTS (SELECT 1 FROM pg_database WHERE datname = $1) AS exists",
      [targetDatabaseName],
    );

    if (!existing.rows[0]?.exists) {
      await admin.query(`CREATE DATABASE "${targetDatabaseName}"`);
      console.log(`Created isolated database: ${targetDatabaseName}`);
    } else {
      console.log(`Isolated database already exists: ${targetDatabaseName}`);
    }
  } finally {
    await admin.end();
  }

  await ensureSchema();
  await getPool().end?.();
  console.log("Aqlan Center Mini v2 schema is ready.");
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "Database provisioning failed.");
  process.exitCode = 1;
});
