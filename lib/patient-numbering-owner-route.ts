import { NextResponse } from "next/server";
import { sessionCredentialVersion, type SessionPayload } from "./auth";
import { NO_STORE } from "./canonical-patient-http";
import { ensureSchema, getPool } from "./db";
import { bodyErrorResponse, readJsonBody } from "./http-body";
import { readStaffEntryMode, staffLifecycleLockKey } from "./legacy-staff-schema.mjs";
import { verifySovereignOwnerOnClient } from "./patient-numbering-authority";
import {
  changeNumberingFloorOn,
  numberingDatabaseError,
  numberingLocks,
  PatientNumberingError,
  previewNumberingOn,
} from "./patient-numbering-db";
import { patientNumberingErrorResponse } from "./patient-numbering-response";
import { JSON_BODY_LIMIT_BYTES } from "./security-limits";
import { withTransaction } from "./transactions";

function ownerForbidden() {
  return NextResponse.json(
    { code: "forbidden", message: "إعداد الترقيم محصور بالمالك المحمي." },
    { status: 403, headers: NO_STORE },
  );
}

function hasVerifiedSessionShape(session: SessionPayload | null | undefined): session is SessionPayload {
  return Boolean(
    session
    && session.role === "admin"
    && Number.isSafeInteger(session.userId)
    && session.userId > 0
    && typeof session.username === "string"
    && session.username.trim().length > 0
    && typeof session.credentialVersion === "string"
    && session.credentialVersion.length > 0
    && typeof session.expiresAt === "number"
    && session.expiresAt > Date.now(),
  );
}

async function withVerifiedStudioOwnerNumbering<T>(
  session: SessionPayload,
  work: (
    client: Parameters<typeof previewNumberingOn>[0],
    actor: { username: string; role: string },
    recheckOwner: () => Promise<void>,
  ) => Promise<T>,
): Promise<T> {
  await ensureSchema();
  return withTransaction(getPool(), async (client) => {
    await client.query("SELECT pg_advisory_xact_lock_shared(hashtextextended($1, 0))", [
      staffLifecycleLockKey(),
    ]);
    if ((await readStaffEntryMode(client)) !== "legacy") {
      throw new PatientNumberingError("forbidden", "إعداد الترقيم محصور بالمالك المحمي.");
    }

    const assertOwner = async () => {
      if (session.expiresAt <= Date.now()) {
        throw new PatientNumberingError("forbidden", "انتهت الجلسة. سجّل الدخول من جديد.");
      }
      const { rows } = await client.query<{
        id: number;
        username: string;
        role: string;
        is_active: boolean;
        password_hash: string;
      }>(
        "SELECT id, username, role, is_active, password_hash FROM users WHERE id = $1 LIMIT 1 FOR SHARE",
        [session.userId],
      );
      const user = rows[0];
      if (
        !user
        || !user.is_active
        || user.role !== "admin"
        || user.username.toLowerCase() !== session.username.toLowerCase()
        || session.credentialVersion !== sessionCredentialVersion(user.password_hash)
      ) {
        throw new PatientNumberingError("forbidden", "إعداد الترقيم محصور بالمالك المحمي.");
      }
      const verifiedOwner = await verifySovereignOwnerOnClient(client, {
        userId: user.id,
        username: user.username,
        role: user.role,
      });
      if (!verifiedOwner) {
        throw new PatientNumberingError("forbidden", "إعداد الترقيم محصور بالمالك المحمي.");
      }
      return { username: user.username, role: user.role };
    };

    await assertOwner();
    await numberingLocks(client);
    const actor = await assertOwner();
    return work(client, actor, async () => {
      await assertOwner();
    });
  });
}

export async function studioSettingsPatientNumberingGet(session: SessionPayload | null): Promise<NextResponse> {
  if (!session) {
    return NextResponse.json({ message: "سجّل الدخول من جديد." }, { status: 401, headers: NO_STORE });
  }
  if (!hasVerifiedSessionShape(session)) {
    return ownerForbidden();
  }
  try {
    const preview = await withVerifiedStudioOwnerNumbering(session, (client) => previewNumberingOn(client));
    return NextResponse.json(preview, { headers: NO_STORE });
  } catch (error) {
    const mapped = numberingDatabaseError(error);
    if (mapped instanceof PatientNumberingError) {
      return patientNumberingErrorResponse(mapped);
    }
    return NextResponse.json(
      { message: "تعذّر إتمام عملية الترقيم. حدّث المعاينة قبل المحاولة مجددًا." },
      { status: 500, headers: NO_STORE },
    );
  }
}

export async function studioSettingsPatientNumberingPatch(
  request: Request,
  session: SessionPayload | null,
): Promise<NextResponse> {
  if (!session) {
    return NextResponse.json({ message: "سجّل الدخول من جديد." }, { status: 401, headers: NO_STORE });
  }
  if (!hasVerifiedSessionShape(session)) {
    return ownerForbidden();
  }

  let input: Record<string, unknown>;
  try {
    const body = await readJsonBody(request, JSON_BODY_LIMIT_BYTES);
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return NextResponse.json({ message: "الطلب غير صالح." }, { status: 400, headers: NO_STORE });
    }
    input = body as Record<string, unknown>;
  } catch (error) {
    return bodyErrorResponse(error) ?? NextResponse.json({ message: "الطلب غير صالح." }, { status: 400, headers: NO_STORE });
  }

  try {
    const updated = await withVerifiedStudioOwnerNumbering(session, (client, actor, recheckOwner) =>
      changeNumberingFloorOn(
        client,
        {
          prefix: input.prefix,
          minimumNext: input.minimumNext,
          expectedVersion: input.expectedVersion,
          expectedNextNumber: input.expectedNextNumber,
          reason: input.reason,
        },
        actor,
        recheckOwner,
      ),
    );
    return NextResponse.json(updated, { headers: NO_STORE });
  } catch (error) {
    const mapped = numberingDatabaseError(error);
    if (mapped instanceof PatientNumberingError) {
      return patientNumberingErrorResponse(mapped);
    }
    return NextResponse.json(
      { message: "تعذّر إتمام عملية الترقيم. حدّث المعاينة قبل المحاولة مجددًا." },
      { status: 500, headers: NO_STORE },
    );
  }
}
