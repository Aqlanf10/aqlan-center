import { readExplicitOwner } from "@/lib/verified-owner-binding";
import { NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { getPool, listUsers } from "@/lib/db";
import {
  listActiveOrthoDelegations,
  listAllOrthoRules,
  listOrthoPrivacyAuditLogs,
  resolveSessionOrthoPermissions,
} from "@/lib/ortho-privacy-db";
import {
  ORTHO_FIELD_PERMISSION_MATRIX,
  ORTHO_PERMISSION_CATALOG,
  ORTHO_SCOPE_TYPES,
  OWNER_ONLY_PERMISSIONS,
} from "@/lib/orthocore/orthoPermissions";
import type { UserRole } from "@/lib/orthocore/types";

export const dynamic = "force-dynamic";

function toOrthoRole(role: string): UserRole {
  if (role === "admin") return "admin";
  if (role === "doctor") return "doctor";
  if (role === "assistant") return "assistant";
  return "reception";
}

export async function GET() {
  const session = await requireSession();
  if (!session) return NextResponse.json({ message: "انتهت الجلسة." }, { status: 401 });

  const resolved = await resolveSessionOrthoPermissions(session);
  if (!resolved.canManagePrivacy) {
    return NextResponse.json({ message: "إدارة خصوصية التقويم للمالك الحقيقي أو المفوَّضين رسميًا فقط." }, { status: 403 });
  }

  const [rules, delegations, auditLogs, users, ownerBinding] = await Promise.all([
    listAllOrthoRules(300),
    listActiveOrthoDelegations(),
    listOrthoPrivacyAuditLogs(120),
    listUsers().catch(() => []),
    readExplicitOwner(getPool()),
  ]);

  const staff = users.map((u) => ({
    id: String(u.id),
    username: u.username,
    full_name_ar: u.displayName || u.username,
    full_name_en: u.displayName || u.username,
    role: toOrthoRole(u.role),
    is_owner: (u.isActive && u.role === "admin" && ownerBinding?.ownerUserId === u.id),
    title_ar: (u.isActive && u.role === "admin" && ownerBinding?.ownerUserId === u.id) ? "المالك (Owner)" : u.role === "admin" ? "مدير (Manager)" : u.role,
    title_en: (u.isActive && u.role === "admin" && ownerBinding?.ownerUserId === u.id) ? "Owner" : u.role === "admin" ? "Manager" : u.role,
  }));

  return NextResponse.json({
    isOwner: resolved.isOwner,
    rules,
    delegations,
    auditLogs,
    staff,
    catalog: ORTHO_PERMISSION_CATALOG,
    scopeTypes: ORTHO_SCOPE_TYPES,
    fieldMatrixCatalog: ORTHO_FIELD_PERMISSION_MATRIX,
    ownerOnlyKeys: Array.from(OWNER_ONLY_PERMISSIONS),
  });
}
