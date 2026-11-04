"use client";

import { useCallback, useEffect, useState } from "react";
import { formatMoney, type Currency } from "@/lib/money";
import { INTAKE_CONDITIONS, type IntakeAnswers } from "@/lib/intake";
import { friendlyDateLong } from "@/lib/reminders";

/**
 * بوابة المريض.
 *
 * وهي شاشةٌ تُفتح على هاتفٍ في الشارع لا على مكتب: خطٌّ كبير، وأزرارٌ تُطال بالإبهام،
 * ورقمٌ واحد أعلى الصفحة هو ما جاء من أجله — **كم عليّ**. وما بعده تفصيله.
 *
 * ولا تفعل إلا شيئًا واحدًا: **تأكيد الحضور**. لا تدفع ولا تُعدّل ولا تحجز — والحجز
 * طلبٌ تؤكّده الاستقبال في `/book`. فبوابةٌ تكتب في المواعيد مباشرةً تملأ يومًا
 * بأسماء لم يرها أحد، وهو عين ما بُني البرنامج ليمنعه.
 */

interface Me { fullName: string; patientNumber: string }

interface AppointmentView {
  id: number;
  scheduledDate: string;
  scheduledTime: string;
  appointmentType: string | null;
  note: string | null;
  confirmedAt: string | null;
  confirmable: boolean;
}

interface Statement {
  balance: { dueMinor: number; billedMinor: number; collectedMinor: number; openingMinor: number };
  baseCurrency: Currency;
  invoices: { id: number; invoiceNumber: string; createdAt: string; totalMinor: number; discountMinor: number; status: string }[];
  payments: { id: number; receiptNumber: string; createdAt: string; kind: string; baseAmountMinor: number }[];
}

interface PortalPlan {
  id: number;
  revision: string;
  installments: { number: number; dueDate: string; amountMinor: number }[];
  title: string;
  totalMinor: number;
  baseCurrency: Currency;
  status: string;
  startDate: string;
  note: string | null;
  versionNumber: number;
  consentAt: string | null;
  portalDecision: "accepted" | "declined" | null;
  portalDecidedAt: string | null;
  portalDecisionNote: string | null;
  items: {
    id: number;
    serviceName: string;
    toothCode: number | null;
    surfaces: string | null;
    quantity: number;
    unitPriceMinor: number;
    totalMinor: number;
    status: string;
  }[];
}

const STATUS_LABEL: Record<string, string> = {
  open: "غير مسدّدة", paid: "مسدّدة", cancelled: "ملغاة",
};

export default function PortalPage() {
  const [me, setMe] = useState<Me | null>(null);
  const [checking, setChecking] = useState(true);
  const [phone, setPhone] = useState("");
  const [patientNumber, setPatientNumber] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [appointments, setAppointments] = useState<AppointmentView[]>([]);
  const [statement, setStatement] = useState<Statement | null>(null);
  const [plans, setPlans] = useState<PortalPlan[]>([]);
  const [intake, setIntake] = useState<(IntakeAnswers & { submittedAt: string }) | null>(null);
  const [editingIntake, setEditingIntake] = useState(false);

  const loadMine = useCallback(async () => {
    try {
      const [appointmentsResponse, statementResponse, intakeResponse, plansResponse] = await Promise.all([
        fetch("/api/portal/appointments", { cache: "no-store" }),
        fetch("/api/portal/statement", { cache: "no-store" }),
        fetch("/api/portal/intake", { cache: "no-store" }),
        fetch("/api/portal/plans", { cache: "no-store" }),
      ]);
      if (appointmentsResponse.ok) {
        setAppointments((await appointmentsResponse.json()).appointments as AppointmentView[]);
      }
      if (statementResponse.ok) setStatement(await statementResponse.json());
      if (intakeResponse.ok) setIntake((await intakeResponse.json()).intake);
      if (plansResponse.ok) setPlans((await plansResponse.json()).plans as PortalPlan[]);
    } catch {
      setError("تعذّر الاتصال. تحقّق من الشبكة.");
    }
  }, []);

  useEffect(() => {
    void (async () => {
      try {
        const response = await fetch("/api/portal/me", { cache: "no-store" });
        if (response.ok) {
          setMe(await response.json());
          await loadMine();
        }
      } catch { /* تبقى شاشة الدخول */ }
      finally { setChecking(false); }
    })();
  }, [loadMine]);

  const signIn = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    try {
      const response = await fetch("/api/portal/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ phone, patientNumber }),
      });
      const payload = await response.json().catch(() => null);
      if (!response.ok) { setError(payload?.message ?? "تعذّر الدخول."); return; }
      setMe(payload as Me);
      setError(null);
      await loadMine();
    } catch {
      setError("تعذّر الاتصال. تحقّق من الشبكة.");
    } finally {
      setBusy(false);
    }
  };

  const signOut = async () => {
    await fetch("/api/portal/logout", { method: "POST" }).catch(() => {});
    setMe(null);
    setAppointments([]);
    setStatement(null);
    setPlans([]);
    setIntake(null);
  };

  const confirm = async (appointmentId: number) => {
    setBusy(true);
    try {
      const response = await fetch("/api/portal/appointments/confirm", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ appointmentId }),
      });
      const payload = await response.json().catch(() => null);
      // رسالة الخادم تُعرض كما هي: «هذا الموعد مضى» تقول للمريض ماذا يفعل،
      // و«تعذّر» تقول له أن يعيد الضغط.
      setError(response.ok ? null : (payload?.message ?? "تعذّر تأكيد الموعد."));
      await loadMine();
    } catch {
      setError("تعذّر الاتصال. تحقّق من الشبكة.");
    } finally {
      setBusy(false);
    }
  };

  if (checking) {
    return <main className="p-6 text-center text-sm text-slate-400">جارٍ التحميل…</main>;
  }

  if (!me) {
    return (
      <main className="mx-auto max-w-sm p-5">
        <h1 className="mb-1 text-xl font-bold text-navy-900">بوابتي</h1>
        <p className="mb-5 text-xs font-medium text-slate-500">
          ادخل برقم جوالك المسجَّل في المركز ورقم ملفك.
        </p>

        {error ? (
          <p role="alert" className="mb-4 rounded-xl border border-red-200 bg-red-50 px-4 py-2 text-sm text-red-700">{error}</p>
        ) : null}

        <form onSubmit={signIn} aria-label="دخول البوابة">
          <label className="mb-1 block text-[11px] font-bold text-slate-500">رقم الجوال</label>
          <input
            value={phone}
            onChange={(event) => setPhone(event.target.value)}
            aria-label="رقم الجوال"
            inputMode="tel"
            dir="ltr"
            className="mb-3 w-full rounded-xl border border-slate-200 px-3 py-3 text-base outline-none focus:border-brand-blue"
          />
          <label className="mb-1 block text-[11px] font-bold text-slate-500">رقم الملف</label>
          <input
            value={patientNumber}
            onChange={(event) => setPatientNumber(event.target.value)}
            aria-label="رقم الملف"
            dir="ltr"
            placeholder="P-00042"
            className="mb-4 w-full rounded-xl border border-slate-200 px-3 py-3 text-base outline-none focus:border-brand-blue"
          />
          <button
            type="submit"
            disabled={busy || !phone.trim() || !patientNumber.trim()}
            className="w-full rounded-xl bg-navy-900 py-3 text-sm font-extrabold text-white disabled:opacity-40"
          >
            دخول
          </button>
        </form>

        <p className="mt-4 text-[11px] leading-5 text-slate-400">
          رقم ملفك مكتوب على سند القبض وعلى تقاريرك. وإن لم تجده فاتّصل بالمركز.
        </p>
      </main>
    );
  }

  const due = statement?.balance.dueMinor ?? 0;

  return (
    <main className="mx-auto max-w-md p-4 pb-16">
      <header className="mb-4 flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 className="truncate text-lg font-bold text-navy-900">{me.fullName}</h1>
          <p className="text-[11px] font-semibold text-slate-400" dir="ltr">{me.patientNumber}</p>
        </div>
        <button onClick={signOut} className="shrink-0 text-xs font-bold text-slate-500">خروج</button>
      </header>

      {error ? (
        <p role="alert" className="mb-4 rounded-xl border border-red-200 bg-red-50 px-4 py-2 text-sm text-red-700">{error}</p>
      ) : null}

      {/* الرقم الذي جاء من أجله أوّلًا، وتفصيله بعده. */}
      {statement ? (
        <section
          aria-label="رصيد الحساب"
          className={`mb-4 rounded-2xl border p-4 text-center ${
            due > 0 ? "border-warning-300 bg-warning-50" : "border-success-300 bg-success-50"
          }`}
        >
          <p className="text-[11px] font-bold opacity-60">حسابك في المركز</p>
          <p className="mt-1 text-2xl font-bold leading-none">
            {due === 0
              ? "مسدَّد"
              : due > 0
              ? formatMoney(due, statement.baseCurrency)
              : `لك ${formatMoney(-due, statement.baseCurrency)}`}
          </p>
          {due > 0 ? <p className="mt-1 text-[11px] font-semibold opacity-70">المتبقّي عليك</p> : null}
        </section>
      ) : null}

      <section className="mb-4" aria-label="مواعيدي">
        <h2 className="mb-2 text-sm font-bold text-navy-900">مواعيدي</h2>
        {appointments.length === 0 ? (
          <p className="rounded-2xl border border-slate-200 bg-white py-6 text-center text-xs text-slate-500">
            لا مواعيد مسجّلة. اطلب موعدًا من صفحة الحجز أو اتّصل بالمركز.
          </p>
        ) : (
          <ul className="space-y-2">
            {appointments.map((one) => (
              <li key={one.id} className="rounded-2xl border border-slate-200 bg-white p-3">
                <p className="text-sm font-bold text-navy-900">
                  {friendlyDateLong(one.scheduledDate)} — {one.scheduledTime}
                </p>
                {one.appointmentType ? (
                  <p className="mt-0.5 text-[11px] font-semibold text-slate-500">{one.appointmentType}</p>
                ) : null}
                {one.confirmedAt ? (
                  <p className="mt-2 text-[11px] font-bold text-success-900">أكّدتَ حضورك ✓</p>
                ) : one.confirmable ? (
                  <button
                    onClick={() => { void confirm(one.id); }}
                    disabled={busy}
                    className="mt-2 w-full rounded-xl bg-navy-900 py-2.5 text-xs font-extrabold text-white disabled:opacity-40"
                  >
                    أؤكّد حضوري
                  </button>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </section>

      <TreatmentPlansSection plans={plans} busy={busy} setBusy={setBusy} onReload={loadMine} onError={setError} />

      <IntakeSection
        intake={intake}
        editing={editingIntake}
        onEdit={() => setEditingIntake(true)}
        onSaved={async (saved) => {
          setIntake(saved);
          setEditingIntake(false);
          await loadMine();
        }}
        onError={setError}
      />

      {statement ? (
        <section aria-label="تفصيل الحساب">
          <h2 className="mb-2 text-sm font-bold text-navy-900">تفصيل الحساب</h2>
          <ul className="space-y-1">
            {statement.invoices.map((invoice) => (
              <li key={`invoice-${invoice.id}`} className="flex items-center justify-between gap-2 rounded-xl bg-slate-50 px-3 py-2 text-[11px]">
                <span className="min-w-0 truncate">
                  فاتورة <span dir="ltr">{invoice.invoiceNumber}</span>
                  <span className="mr-1.5 text-slate-400">{STATUS_LABEL[invoice.status] ?? invoice.status}</span>
                </span>
                <span className="shrink-0 font-bold">
                  {formatMoney(invoice.totalMinor - invoice.discountMinor, statement.baseCurrency)}
                </span>
              </li>
            ))}
            {statement.payments.map((payment) => (
              <li key={`payment-${payment.id}`} className="flex items-center justify-between gap-2 rounded-xl bg-success-50 px-3 py-2 text-[11px]">
                <span className="min-w-0 truncate">
                  {payment.kind === "refund" ? "استرداد" : "دفعة"} <span dir="ltr">{payment.receiptNumber}</span>
                </span>
                <span className="shrink-0 font-bold">
                  {formatMoney(payment.baseAmountMinor, statement.baseCurrency)}
                </span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </main>
  );
}

/* ------------------------------------------------------------------ */

function TreatmentPlansSection({
  plans, busy, setBusy, onReload, onError,
}: {
  plans: PortalPlan[];
  busy: boolean;
  setBusy: (value: boolean) => void;
  onReload: () => Promise<void>;
  onError: (message: string | null) => void;
}) {
  const [openPlan, setOpenPlan] = useState<number | null>(null);
  const [decisionFor, setDecisionFor] = useState<number | null>(null);
  const [decision, setDecision] = useState<"accepted" | "declined">("accepted");
  const [signer, setSigner] = useState("");
  const [note, setNote] = useState("");

  const submitDecision = async (planId: number) => {
    if (busy) return;
    setBusy(true);
    onError(null);
    try {
      const response = await fetch("/api/portal/plans/decision", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ planId, decision, signer, note, revision: plans.find((plan) => plan.id === planId)?.revision }),
      });
      const payload = await response.json().catch(() => null);
      if (!response.ok) {
        onError(payload?.message ?? "تعذّر تسجيل القرار.");
        if (response.status === 409) {
          setDecisionFor(null); setSigner(""); setNote("");
          await onReload();
        }
        return;
      }
      setDecisionFor(null);
      setSigner("");
      setNote("");
      await onReload();
    } catch {
      onError("تعذّر الاتصال. تحقّق من الشبكة.");
    } finally {
      setBusy(false);
    }
  };

  const visible = plans.filter((plan) => plan.status === "active" || Boolean(plan.consentAt) || Boolean(plan.portalDecision));
  if (visible.length === 0) return null;

  return (
    <section className="mb-4" aria-label="خطط علاجي">
      <div className="mb-2 flex items-center justify-between gap-2">
        <h2 className="text-sm font-bold text-navy-900">خطط علاجي</h2>
        <span className="text-[10px] font-semibold text-slate-400">يمكنك مراجعة الاتفاق وقبوله من هنا</span>
      </div>
      <ul className="space-y-2">
        {visible.map((plan) => {
          const accepted = Boolean(plan.consentAt) || plan.portalDecision === "accepted";
          const declined = plan.portalDecision === "declined";
          return (
            <li key={plan.id} className="rounded-2xl border border-slate-200 bg-white p-3">
              <button
                type="button"
                onClick={() => setOpenPlan((current) => current === plan.id ? null : plan.id)}
                className="flex w-full items-start gap-3 text-right"
              >
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-extrabold text-navy-900">{plan.title}</span>
                  <span className="mt-0.5 block text-[10px] font-semibold text-slate-400">
                    إصدار {plan.versionNumber} · {friendlyDateLong(plan.startDate)}
                  </span>
                </span>
                <span className="text-left">
                  <span className="block text-sm font-extrabold text-navy-900">{formatMoney(plan.totalMinor, plan.baseCurrency)}</span>
                  <span className={`mt-1 inline-block rounded-full px-2 py-0.5 text-[9px] font-bold ${
                    accepted ? "bg-success-50 text-success-900"
                      : declined ? "bg-red-50 text-red-700"
                      : "bg-warning-50 text-warning-900"
                  }`}>
                    {accepted ? "مقبولة" : declined ? "مرفوضة" : "بانتظار قرارك"}
                  </span>
                </span>
              </button>

              {openPlan === plan.id ? (
                <div className="mt-3 border-t border-slate-100 pt-3">
                  {plan.items.length > 0 ? (
                    <ul className="space-y-1.5">
                      {plan.items.map((item) => (
                        <li key={item.id} className="flex items-start justify-between gap-3 rounded-xl bg-slate-50 px-3 py-2 text-[11px]">
                          <span className="min-w-0">
                            <span className="block font-bold text-slate-700">{item.serviceName}</span>
                            {item.toothCode ? (
                              <span className="mt-0.5 block text-[9px] font-semibold text-slate-400">
                                سن {item.toothCode}{item.surfaces ? ` · ${item.surfaces}` : ""}
                              </span>
                            ) : null}
                          </span>
                          <span className="shrink-0 font-bold text-slate-700">{formatMoney(item.totalMinor, plan.baseCurrency)}</span>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="rounded-xl bg-slate-50 px-3 py-2 text-[11px] text-slate-500">
                      خطة بمبلغ متفق عليه دون بنود تفصيلية.
                    </p>
                  )}

                  {plan.installments.length > 0 ? (
                    <div className="mt-3 rounded-xl bg-slate-50 p-3">
                      <h3 className="mb-2 text-xs font-bold text-navy-900">جدول الأقساط المتفق عليه</h3>
                      <ul className="space-y-2 text-[11px]">
                        {plan.installments.map((installment) => (
                          <li key={installment.number} className="flex justify-between gap-3">
                            <span>القسط {installment.number} · {friendlyDateLong(installment.dueDate)}</span>
                            <strong>{formatMoney(installment.amountMinor, plan.baseCurrency)}</strong>
                          </li>
                        ))}
                      </ul>
                    </div>
                  ) : null}

                  {plan.note ? <p className="mt-2 text-[10px] leading-5 text-slate-500">{plan.note}</p> : null}

                  {!accepted && !declined && plan.status === "active" ? (
                    decisionFor === plan.id ? (
                      <div className="mt-3 rounded-xl border border-slate-200 bg-slate-50 p-3">
                        <div className="mb-2 flex gap-2">
                          <button
                            type="button"
                            onClick={() => setDecision("accepted")}
                            className={`flex-1 rounded-xl border px-3 py-2 text-xs font-bold ${
                              decision === "accepted" ? "border-success-500 bg-success-50 text-success-900" : "border-slate-200 bg-white text-slate-600"
                            }`}
                          >
                            أوافق
                          </button>
                          <button
                            type="button"
                            onClick={() => setDecision("declined")}
                            className={`flex-1 rounded-xl border px-3 py-2 text-xs font-bold ${
                              decision === "declined" ? "border-red-400 bg-red-50 text-red-700" : "border-slate-200 bg-white text-slate-600"
                            }`}
                          >
                            لا أوافق
                          </button>
                        </div>

                        {decision === "accepted" ? (
                          <label className="mb-2 block">
                            <span className="mb-1 block text-[10px] font-bold text-slate-500">اكتب اسمك الكامل كتوقيع إلكتروني</span>
                            <input
                              value={signer}
                              onChange={(event) => setSigner(event.target.value)}
                              className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm outline-none focus:border-brand-blue"
                            />
                          </label>
                        ) : null}
                        <textarea
                          value={note}
                          onChange={(event) => setNote(event.target.value)}
                          placeholder={decision === "declined" ? "سبب الرفض أو ما الذي تريد تعديله؟ (اختياري)" : "ملاحظة (اختياري)"}
                          rows={2}
                          className="mb-2 w-full resize-none rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs outline-none focus:border-brand-blue"
                        />
                        <div className="flex gap-2">
                          <button
                            type="button"
                            onClick={() => void submitDecision(plan.id)}
                            disabled={busy || (decision === "accepted" && signer.trim().length < 2)}
                            className="flex-1 rounded-xl bg-navy-900 py-2.5 text-xs font-extrabold text-white disabled:opacity-40"
                          >
                            ثبّت قراري
                          </button>
                          <button
                            type="button"
                            onClick={() => setDecisionFor(null)}
                            className="rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-xs font-bold text-slate-600"
                          >
                            إلغاء
                          </button>
                        </div>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => { setDecisionFor(plan.id); setDecision("accepted"); }}
                        className="mt-3 w-full rounded-xl bg-navy-900 py-2.5 text-xs font-extrabold text-white"
                      >
                        مراجعة وقبول / رفض الخطة
                      </button>
                    )
                  ) : accepted ? (
                    <p className="mt-3 rounded-xl bg-success-50 px-3 py-2 text-[11px] font-bold text-success-900">
                      تم تثبيت موافقتك على هذا الإصدار، ولا يمكن تعديل بنوده بصمت بعد الآن.
                    </p>
                  ) : (
                    <p className="mt-3 rounded-xl bg-red-50 px-3 py-2 text-[11px] font-bold text-red-700">
                      سُجّل أنك لا توافق على هذا الإصدار. سيتواصل المركز معك لمراجعته.
                    </p>
                  )}
                </div>
              ) : null}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/* ------------------------------------------------------------------ */

/**
 * الاستمارة الصحّية.
 *
 * وتُملأ في البيت لا على الطاولة: التاريخ الطبي يُملأ اليوم والمريض واقف والاستقبال
 * تكتب عنه — دقائقُ لكل مريضٍ جديد وطابورٌ خلفه. وأخطر من ذلك أنه يُملأ على عجل:
 * يُسأل «عندك شيء؟» فيقول «لا» وهو على مميّع دم.
 *
 * وتُعرض آخرُ إجابةٍ ليُحدّثها لا ليعيدها من الصفر: من ملأها مرّةً ثم طُلب منه أن
 * يبدأ من جديد لا يملؤها ثانية.
 */
function IntakeSection({ intake, editing, onEdit, onSaved, onError }: {
  intake: (IntakeAnswers & { submittedAt: string }) | null;
  editing: boolean;
  onEdit: () => void;
  onSaved: (saved: IntakeAnswers & { submittedAt: string }) => Promise<void>;
  onError: (message: string | null) => void;
}) {
  const [conditions, setConditions] = useState<string[]>(intake?.conditions ?? []);
  const [allergies, setAllergies] = useState(intake?.allergies ?? "");
  const [medications, setMedications] = useState(intake?.medications ?? "");
  const [emergencyName, setEmergencyName] = useState(intake?.emergencyName ?? "");
  const [emergencyPhone, setEmergencyPhone] = useState(intake?.emergencyPhone ?? "");
  const [saving, setSaving] = useState(false);

  const toggle = (key: string) =>
    setConditions((current) =>
      current.includes(key) ? current.filter((one) => one !== key) : [...current, key]);

  const send = async (event: React.FormEvent) => {
    event.preventDefault();
    setSaving(true);
    try {
      const response = await fetch("/api/portal/intake", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ conditions, allergies, medications, emergencyName, emergencyPhone }),
      });
      const payload = await response.json().catch(() => null);
      if (!response.ok) { onError(payload?.message ?? "تعذّر حفظ استمارتك."); return; }
      onError(null);
      await onSaved(payload.intake);
    } catch {
      onError("تعذّر الاتصال. تحقّق من الشبكة.");
    } finally {
      setSaving(false);
    }
  };

  if (!editing) {
    return (
      <section className="mb-4 rounded-2xl border border-slate-200 bg-white p-4" aria-label="استمارتي الصحّية">
        <h2 className="mb-1 text-sm font-bold text-navy-900">استمارتي الصحّية</h2>
        {intake ? (
          <>
            <p className="text-[11px] font-semibold text-slate-500">
              أرسلتَها {friendlyDateLong(intake.submittedAt.slice(0, 10))}
            </p>
            <p className="mt-2 text-xs font-bold text-navy-900">
              {intake.conditions.length > 0
                ? intake.conditions
                    .map((key) => INTAKE_CONDITIONS.find((one) => one.key === key)?.label ?? key)
                    .join(" · ")
                : "لم تذكر حالاتٍ مزمنة"}
            </p>
            {intake.allergies ? (
              <p className="mt-1 text-[11px] text-slate-600">حساسية: {intake.allergies}</p>
            ) : null}
          </>
        ) : (
          <p className="text-[11px] leading-5 text-slate-500">
            املأها قبل زيارتك — يعرفها الطبيب قبل أن يبدأ، ولا تُملأ على الطاولة والباب مزدحم.
          </p>
        )}
        <button
          onClick={onEdit}
          className="mt-3 w-full rounded-xl border border-navy-900 py-2.5 text-xs font-extrabold text-navy-900"
        >
          {intake ? "تحديث استمارتي" : "املأ الاستمارة"}
        </button>
      </section>
    );
  }

  return (
    <form onSubmit={send} className="mb-4 rounded-2xl border border-slate-200 bg-white p-4" aria-label="الاستمارة الصحّية">
      <h2 className="mb-1 text-sm font-bold text-navy-900">استمارتي الصحّية</h2>
      <p className="mb-3 text-[11px] leading-5 text-slate-500">
        أشِّر على ما ينطبق عليك. ما تكتبه هنا يقرؤه طبيبك قبل زيارتك.
      </p>

      <fieldset className="mb-3">
        <legend className="mb-2 text-[11px] font-bold text-slate-500">هل لديك شيء من هذه؟</legend>
        <div className="flex flex-wrap gap-1.5">
          {INTAKE_CONDITIONS.map((condition) => (
            <button
              key={condition.key}
              type="button"
              onClick={() => toggle(condition.key)}
              aria-pressed={conditions.includes(condition.key)}
              className={`rounded-lg px-3 py-2 text-xs font-semibold ${
                conditions.includes(condition.key)
                  ? "bg-navy-900 text-white"
                  : "border border-slate-200 bg-white text-navy-800"
              }`}
            >
              {condition.label}
            </button>
          ))}
        </div>
      </fieldset>

      <label className="mb-1 block text-[11px] font-bold text-slate-500">حساسية من دواء أو مادّة</label>
      <input
        value={allergies}
        onChange={(event) => setAllergies(event.target.value)}
        aria-label="الحساسية"
        placeholder="مثل: البنسلين"
        className="mb-3 w-full rounded-xl border border-slate-200 px-3 py-2.5 text-sm"
      />

      <label className="mb-1 block text-[11px] font-bold text-slate-500">أدوية تأخذها الآن</label>
      <input
        value={medications}
        onChange={(event) => setMedications(event.target.value)}
        aria-label="الأدوية"
        className="mb-3 w-full rounded-xl border border-slate-200 px-3 py-2.5 text-sm"
      />

      <div className="mb-3 flex flex-wrap gap-2">
        <input
          value={emergencyName}
          onChange={(event) => setEmergencyName(event.target.value)}
          aria-label="اسم من يُتّصل به عند الطوارئ"
          placeholder="من يُتّصل به عند الطوارئ"
          className="min-w-[8rem] flex-1 rounded-xl border border-slate-200 px-3 py-2.5 text-sm"
        />
        <input
          value={emergencyPhone}
          onChange={(event) => setEmergencyPhone(event.target.value)}
          aria-label="جوال الطوارئ"
          inputMode="tel"
          dir="ltr"
          className="min-w-[8rem] flex-1 rounded-xl border border-slate-200 px-3 py-2.5 text-sm"
        />
      </div>

      <button
        type="submit"
        disabled={saving}
        className="w-full rounded-xl bg-navy-900 py-3 text-sm font-extrabold text-white disabled:opacity-40"
      >
        إرسال الاستمارة
      </button>
      <p className="mt-2 text-[10px] leading-4 text-slate-400">
        كل إرسالٍ يُحفظ نسخةً جديدة ولا يمحو ما قبله — فتبقى معروفةً متى تغيّرت.
      </p>
    </form>
  );
}
