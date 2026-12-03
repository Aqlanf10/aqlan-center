import { NextResponse } from "next/server";
import { findUserByUsername, getSettings, listServices } from "@/lib/db";
import { canViewMoney, isAdmin } from "@/lib/roles";
import { effectiveTemplates } from "@/lib/specialty-templates";
import { requireSession } from "@/lib/session";
import { resolveLiveStaffAccess } from "@/lib/staff-access-server";
import { NO_STORE_HEADERS } from "@/lib/staff-governance";

export const dynamic = "force-dynamic";

/**
 * (SPEC-T1/T2 / Slice 38) قوالب الخطط حسب التخصص مع خدمات الدليل الفعّالة للاختيار.
 * العرض يتطلب `clinical.plans.view` أو `finance.invoices.view` الحيّة، وإظهار الأسعار
 * محصور بمن يملك `finance.invoices.view` أو `finance.clinic_totals.view` أو صلاحية الأسعار للطبيب.
 */
export async function GET() {
  const session = await requireSession();
  if (!session) {
    return NextResponse.json({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, { status: 401, headers: NO_STORE_HEADERS });
  }
  const liveAccess = await resolveLiveStaffAccess(session).catch(() => null);
  if (
    liveAccess &&
    !liveAccess.isOwner &&
    !liveAccess.effective["clinical.plans.view"] &&
    !liveAccess.effective["finance.invoices.view"]
  ) {
    return NextResponse.json(
      { message: "لا تملك صلاحية عرض قوالب الخطط العلاجية." },
      { status: 403, headers: NO_STORE_HEADERS },
    );
  }
  try {
    let showPrices: boolean;
    if (liveAccess) {
      if (
        liveAccess.isOwner ||
        liveAccess.effective["finance.invoices.view"] ||
        liveAccess.effective["finance.clinic_totals.view"]
      ) {
        showPrices = true;
      } else if (session.role === "doctor") {
        const user = await findUserByUsername(session.username).catch(() => null);
        showPrices = Boolean(user?.permissions?.canViewServicePrices);
      } else {
        showPrices = false;
      }
    } else {
      showPrices = canViewMoney(session.role);
      if (session.role === "doctor") {
        const user = await findUserByUsername(session.username).catch(() => null);
        showPrices = Boolean(user?.permissions?.canViewServicePrices);
      }
    }

    const canEdit = liveAccess
      ? Boolean(liveAccess.isOwner || liveAccess.effective["settings.operational.edit"])
      : isAdmin(session.role);

    const [settings, catalog] = await Promise.all([getSettings(), listServices()]);
    const { templates, customized } = effectiveTemplates(settings["plans.specialty_templates"]);
    const services = catalog.map((service) => ({
      id: service.id, name: service.name, category: service.category,
      sortOrder: service.sortOrder, isActive: service.isActive,
      priceMinor: showPrices ? service.priceMinor : null,
    }));
    return NextResponse.json(
      { templates, customized, canEdit, services, showPrices },
      { headers: NO_STORE_HEADERS },
    );
  } catch {
    return NextResponse.json({ message: "تعذّر تحميل قوالب الخطط." }, { status: 500, headers: NO_STORE_HEADERS });
  }
}
