import { NextResponse } from "next/server";
import { JSON_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import {
  getCephStudy, getPatient, getSettingsSafe, updateCephDiagnosis, updateCephLandmarks,
} from "@/lib/db";
import {
  computeAll, generateCephExpertDiagnosis, suggestLandmarks,
  type LandmarkCode, type Pt,
} from "@/lib/ceph";
import { aiChat, getAiSettings } from "@/lib/ai";
import { canAccessPatient } from "@/lib/patient-access";
import { NO_STORE_HEADERS, hasAnyLiveCap, requireLiveGovernanceAccess } from "@/lib/staff-governance";

export const dynamic = "force-dynamic";

const jsonNoStore = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: NO_STORE_HEADERS });

/**
 * مسار الذكاء الاصطناعي السيفالومتري — تحليل واقتراح.
 *
 * القاعدة الدستورية الطبية (ZONE_B):
 * «الذكاء الاصطناعي يقترح ولا يعتمد.»
 * كل معلم يقترحه هذا المسار يحمل الوسم source: 'suggested' ولا يصير نهائيًا
 * إلا بتأكيد الطبيب واعتماده اليدوي.
 */

const forbidden = () =>
  jsonNoStore({ message: "غير مصرّح لك بالوصول لهذا التحليل." }, 403);

const idFrom = async (context: { params: Promise<{ id: string }> }) => {
  const { id } = await context.params;
  const value = Number(id);
  return Number.isInteger(value) && value > 0 ? value : null;
};

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const gate = await requireLiveGovernanceAccess({
    anyOf: ["clinical.ortho.view", "clinical.ortho.edit", "patients.documents.view"],
    forbiddenMessage: "غير مصرّح لك بالوصول لهذا التحليل.",
  });
  if (!gate.ok) return gate.response;
  const { session, actor } = gate;

  const id = await idFrom(context);
  if (!id) return NextResponse.json({ message: "رقم التحليل غير صالح." }, { status: 400 });

  let body: {
    action?: "suggest-landmarks" | "generate-diagnosis";
    imageWidth?: number;
    imageHeight?: number;
    save?: boolean;
    saveToDiagnosis?: boolean;
    useAiChat?: boolean;
  };

  try {
    body = await readJsonBody(request, JSON_BODY_LIMIT_BYTES);
  } catch (error) { const bounded = bodyErrorResponse(error); if (bounded) return bounded;
    return NextResponse.json({ message: "طلب غير صالح — مطلوب JSON." }, { status: 400 });
  }

  const study = await getCephStudy(id);
  if (!study) {
    return NextResponse.json({ message: "التحليل غير موجود أو مرفوض." }, { status: 404 });
  }
  if (!(await canAccessPatient(session, study.analysis.patientId, "canViewXrays"))) {
    return forbidden();
  }

  // 1) خيار اقتراح المعالم الذكي
  if (body.action === "suggest-landmarks") {
    const currentPoints: Partial<Record<LandmarkCode, Pt>> = {};
    for (const lm of study.landmarks) {
      currentPoints[lm.code] = { x: lm.x, y: lm.y };
    }

    const width = Number(body.imageWidth) > 0 ? Number(body.imageWidth) : 1600;
    const height = Number(body.imageHeight) > 0 ? Number(body.imageHeight) : 1600;

    const patient = await getPatient(study.analysis.patientId);
    let age: number | undefined;
    if (patient?.birthYear) {
      const refYear = study.analysis.xrayDate
        ? new Date(study.analysis.xrayDate).getUTCFullYear()
        : new Date().getUTCFullYear();
      age = Math.max(1, refYear - patient.birthYear);
    }

    const suggestedMap = suggestLandmarks(width, height, currentPoints, { age, gender: patient?.gender });

    const suggestedPoints = (Object.entries(suggestedMap) as [LandmarkCode, Pt][]).map(([code, pt]) => ({
      code,
      x: pt.x,
      y: pt.y,
      // القاعدة الدستورية: المصدر دائمًا 'suggested'
      source: "suggested" as const,
    }));

    let saved = false;
    if (body.save && study.analysis.status === "draft") {
      if (!hasAnyLiveCap(actor, ["clinical.ortho.edit", "patients.documents.upload"])) return forbidden();
      const res = await updateCephLandmarks(id, suggestedPoints, session.username);
      saved = res.ok;
    }

    return jsonNoStore({
      ok: true,
      action: "suggest-landmarks",
      landmarks: suggestedPoints,
      saved,
    });
  }

  // 2) خيار توليد التشخيص التقويمي الذكي وخطة العلاج
  if (body.action === "generate-diagnosis") {
    const patient = await getPatient(study.analysis.patientId);

    let age: number | undefined;
    if (patient?.birthYear) {
      const refYear = study.analysis.xrayDate
        ? new Date(study.analysis.xrayDate).getUTCFullYear()
        : new Date().getUTCFullYear();
      age = Math.max(0, refYear - patient.birthYear);
    }
    const gender = patient?.gender ?? undefined;

    const currentPoints: Partial<Record<LandmarkCode, Pt>> = {};
    for (const lm of study.landmarks) {
      currentPoints[lm.code] = { x: lm.x, y: lm.y };
    }

    const results = computeAll(currentPoints, study.analysis.mmPerPixel ?? NaN);
    const expert = generateCephExpertDiagnosis(results, { age, gender });

    let aiEnhancedText: string | null = null;
    /* (P2-11 — قرار المالك) وصف التحليل السيفالومتري نصٌّ سريري: لا يخرج إلى المزوّد
       الخارجي إلا بتفعيل `ai.clinical_external` صراحةً — وإلا فالتشخيص من المحرك المحلي. */
    const clinicalExternal = (await getSettingsSafe().catch(() => null))?.["ai.clinical_external"] === "true";
    const shouldTryAi = body.useAiChat !== false && clinicalExternal;

    if (shouldTryAi) {
      try {
        const aiSettings = await getAiSettings();
        if (aiSettings.enabled && aiSettings.hasKey) {
          const clinicalContext = `التحليل السيفالومتري:
- التصنيف الهيكلي السهمي: ${expert.sagittalSkeletal.classification} (${expert.sagittalSkeletal.descriptionAr})
- النمط الهيكلي العمودي: ${expert.verticalSkeletal.pattern} (${expert.verticalSkeletal.growthTendencyAr})
- القواطع والتعويض: ${expert.dentalAnalysis.descriptionAr} — ${expert.dentalAnalysis.compensationAr}
- الأنسجة الرخوة والبروفايل: ${expert.aestheticProfile.summaryAr}
- العمر: ${age != null ? `${age} سنة` : "غير مسجل"} | الجنس: ${gender === "male" ? "ذكر" : gender === "female" ? "أنثى" : "غير محدد"}`;

          const res = await aiChat({
            messages: [
              {
                role: "system",
                content:
                  "أنت استشاري تقويم أسنان وخبير سيفالومتري في مركز عقلان. قدم ملخص تشخيصي تقويمي موجز وتوصيات خطة العلاج (القلع vs اللاقلاع، أجهزة تعديل النمو، التوسيع، الزرعات العظمية، أو الجراحة). التزم باللغة العربية الطبية الاحترافية واجعل الناتج لا يتجاوز 180 كلمة.",
              },
              { role: "user", content: clinicalContext },
            ],
            maxTokens: 500,
            temperature: 0.2,
          }, aiSettings);

          if (res.ok && res.content.trim()) {
            aiEnhancedText = res.content.trim();
          }
        }
      } catch {
        // Fallback to pure expert engine gracefully if AI is offline
      }
    }

    const suggestion = {
      skeletal: expert.formatted.skeletal,
      dental: expert.formatted.dental,
      softTissue: expert.formatted.softTissue,
      finalDx: expert.formatted.finalDx,
      recommendationsText: aiEnhancedText || expert.formatted.recommendationsText,
    };

    if (body.saveToDiagnosis && study.analysis.status === "draft") {
      if (!hasAnyLiveCap(actor, ["clinical.ortho.edit", "patients.documents.upload"])) return forbidden();
      await updateCephDiagnosis(
        id,
        {
          skeletal: suggestion.skeletal,
          dental: suggestion.dental,
          softTissue: suggestion.softTissue,
          finalDx: suggestion.finalDx,
          note: suggestion.recommendationsText,
        },
        session.username,
      );
    }

    return jsonNoStore({
      ok: true,
      action: "generate-diagnosis",
      expertDiagnosis: expert,
      aiEnhancedText,
      suggestion,
    });
  }

  return NextResponse.json({ message: "الإجراء action غير مدعوم." }, { status: 400 });
}
