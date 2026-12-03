import { NextResponse } from "next/server";
import { SETTINGS_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import { ensureSchema, getPool } from "@/lib/db";
import {
  configurePatientNumberingByOwner,
  inspectPatientNumbering,
  verifySovereignOwnerOnClient,
} from "@/lib/patient-numbering-authority";
import { NO_STORE_HEADERS, requireLiveGovernanceAccess } from "@/lib/staff-governance";

export const dynamic = "force-dynamic";

const jsonNoStore = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: NO_STORE_HEADERS });

export async function GET(request: Request) {
  const gate = await requireLiveGovernanceAccess({
    anyOf: ["settings.operational.edit", "settings.view"],
    forbiddenMessage: "إعدادات ترقيم الملفات لصاحب صلاحية الإعدادات.",
  });
  if (!gate.ok) return gate.response;
  const { session } = gate;

  const requestedPrefix = new URL(request.url).searchParams.get("prefix") ?? undefined;
  try {
    await ensureSchema();
    const pool = getPool();
    const client = await pool.connect();
    try {
      const [isOwner, state] = await Promise.all([
        verifySovereignOwnerOnClient(client, session),
        inspectPatientNumbering(client, requestedPrefix),
      ]);
      return jsonNoStore({
        ...state,
        canConfigure: isOwner,
      });
    } finally {
      client.release();
    }
  } catch {
    return jsonNoStore({ message: "تعذّر قراءة حالة ترقيم ملفات المرضى." }, 500);
  }
}

export async function POST(request: Request) {
  const gate = await requireLiveGovernanceAccess({
    ownerOnly: true,
    forbiddenMessage: "ضبط ترقيم ملفات المرضى للمالك المستقل فقط.",
  });
  if (!gate.ok) return gate.response;
  const { session } = gate;

  let body: unknown;
  try {
    body = await readJsonBody(request, SETTINGS_BODY_LIMIT_BYTES);
  } catch (error) {
    const bounded = bodyErrorResponse(error);
    if (bounded) return bounded;
    return NextResponse.json({ message: "طلب غير صالح." }, { status: 400 });
  }

  const source = (body ?? {}) as Record<string, unknown>;
  try {
    await ensureSchema();
    const client = await getPool().connect();
    let result;
    try {
      await client.query("BEGIN");
      result = await configurePatientNumberingByOwner(client, session, {
        prefix: source.prefix,
        next: source.next,
        expectedRevision: typeof source.expectedRevision === "string" ? source.expectedRevision : undefined,
        reason: typeof source.reason === "string" ? source.reason : null,
      });
      if (result.ok) {
        await client.query("COMMIT");
      } else {
        await client.query("ROLLBACK");
      }
    } catch (txErr) {
      await client.query("ROLLBACK").catch(() => {});
      throw txErr;
    } finally {
      client.release();
    }

    if (!result.ok) {
      return jsonNoStore(
        { code: result.code, message: result.message },
        result.status,
      );
    }

    return jsonNoStore({
      ...result.state,
      canConfigure: true,
    });
  } catch {
    return NextResponse.json({ message: "تعذّر حفظ إعدادات ترقيم ملفات المرضى." }, { status: 500 });
  }
}
