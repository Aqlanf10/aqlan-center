"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSession } from "@/components/SessionProvider";
import { CLINIC_BASE_CURRENCY, formatMoney, type Currency } from "@/lib/money";
import { PageHeader } from "@/components/PageHeader";
import {
  DENTAL_SUPPLY_PRESETS,
  EXPIRY_SOON_DAYS,
  MOVEMENT_LABEL,
  STOCK_STATUS_LABEL,
  calculateInventoryHealth,
  expiryState,
  itemCategoryLabel,
  stockStatus,
  type BatchRemaining,
  type MovementKind,
  type StockStatus,
} from "@/lib/inventory";
import { useDurablePurchaseAttempt } from "./useDurablePurchaseAttempt";
import { purchaseDocument, PURCHASE_UNCERTAIN } from "@/lib/inventory-purchase-command";
import { friendlyDateLong } from "@/lib/reminders";

interface InventoryItemView {
  id: number;
  name: string;
  category: string;
  unit: string;
  minLevel: number;
  note: string | null;
  isActive: boolean;
  balance: number;
  status: StockStatus;
}

interface Alerts {
  lowItems: { id: number; name: string; balance: number; minLevel: number; status: StockStatus }[];
  expired: { itemId: number; itemName: string; batchId: number; expiryDate: string; remaining: number }[];
  soon: { itemId: number; itemName: string; batchId: number; expiryDate: string; remaining: number }[];
}

interface MovementView {
  id: number;
  kind: MovementKind;
  qty: number;
  expiryDate: string | null;
  reason: string | null;
  visitId: number | null;
  patientId: number | null;
  createdBy: string;
  createdAt: string;
}

interface Detail {
  item: InventoryItemView;
  movements: MovementView[];
  batches: { batches: BatchRemaining[]; adjustTotal: number };
}

const CATEGORIES = [
  { key: "all", label: "الكل", icon: "📦" },
  { key: "anesthesia", label: "تخدير وبنج", icon: "💉" },
  { key: "filling", label: "حشوات وجذور", icon: "🦷" },
  { key: "impression", label: "طبعات ومقاسات", icon: "📐" },
  { key: "ortho", label: "مستلزمات تقويم", icon: "🧲" },
  { key: "surgical", label: "جراحة وزراعة", icon: "🔪" },
  { key: "hygiene", label: "تعقيم ووقاية", icon: "🧤" },
  { key: "lab_supply", label: "مستلزمات معمل", icon: "🧪" },
  { key: "office", label: "قرطاسية وإدارة", icon: "📁" },
  { key: "other", label: "أخرى", icon: "✨" },
];

const STATUS_CLASS: Record<StockStatus, string> = {
  out: "bg-red-50 text-red-700 border-red-200",
  low: "bg-amber-50 text-amber-700 border-amber-200",
  ok: "bg-emerald-50 text-emerald-700 border-emerald-200",
};

const fmt = (n: number): string =>
  Number.isInteger(n) ? String(n) : String(Math.round(n * 1000) / 1000);

export default function InventoryOverview({ integrationEnabled = false }: { integrationEnabled?: boolean }) {
  const session = useSession();
  // Drop draft values and private recovery views on a principal/role switch.
  return <InventoryOverviewContent key={`${session?.username ?? "none"}:${session?.role ?? "none"}`} integrationEnabled={integrationEnabled} />;
}

function InventoryOverviewContent({ integrationEnabled }: { integrationEnabled: boolean }) {
  const session = useSession();
  // (TD-05) الأساس دستوري من الكود.
  const base: Currency = CLINIC_BASE_CURRENCY;
  const isCanonical = session?.canonical === true;
  const canonicalCaps = new Set(session?.capabilities ?? []);
  const isAdmin = isCanonical
    ? session?.isOwner === true || canonicalCaps.has("inventory.costs.view")
    : session?.role === "admin";
  const canBill = isCanonical ? false : (session?.role === "admin" || session?.role === "reception");

  const [suppliersError, setSuppliersError] = useState(false);
  const [suppliers, setSuppliers] = useState<{ id: number; name: string; isActive: boolean }[]>([]);
  useEffect(() => {
    if (!canBill) return;
    let alive = true;
    fetch("/api/parties?kind=supplier", { cache: "no-store" })
      .then(async (response) => {
        if (!response.ok) throw new Error("supplier_read_failed");
        return response.json();
      })
      .then((rows: { id: number; name: string; isActive: boolean }[]) => {
        if (alive && Array.isArray(rows)) {
          setSuppliers(rows);
          setSuppliersError(false);
        }
      })
      .catch(() => {
        if (alive) {
          setSuppliers([]);
          setSuppliersError(true);
        }
      });
    return () => { alive = false; };
  }, [canBill]);
  const [items, setItems] = useState<InventoryItemView[]>([]);
  const [alerts, setAlerts] = useState<Alerts>({ lowItems: [], expired: [], soon: [] });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const movementInFlight = useRef(false);
  const [message, setMessage] = useState<string | null>(null);

  // Filters
  const [activeCategory, setActiveCategory] = useState("all");
  const [statusFilter, setStatusFilter] = useState<"all" | StockStatus>("all");
  const [search, setSearch] = useState("");

  // نموذج بند جديد
  const [showAdd, setShowAdd] = useState(false);
  const [name, setName] = useState("");
  const [category, setCategory] = useState("filling");
  const [unit, setUnit] = useState("علبة");
  const [minLevel, setMinLevel] = useState("3");
  const [initialQty, setInitialQty] = useState("");
  const [initialExpiry, setInitialExpiry] = useState("");

  // لوحة البند المفتوح
  const [detail, setDetail] = useState<Detail | null>(null);
  const [kind, setKind] = useState<MovementKind>("out");
  /* ثمن الوحدة للشراء (من مستودع الوكيل الآخر): يدخل مع الفاتورة ويُشتقّ منه
     المتوسّط المرجّح — فقيمة الرفّ تعرف من هنا لا من إدخالٍ يدويّ عند كل تقرير. */
  const [unitCost, setUnitCost] = useState("");
  /* (P2-10) مورّد الشراء: اختياره يولّد فاتورته في المستحقات مع الإدخال نفسه. */
  const [supplierId, setSupplierId] = useState("");
  const [supplierDue, setSupplierDue] = useState("");
  /* قيمة المخزون للمدير وحده: ما في الرفّ من مال — مشتقّة لا مخزّنة. */
  const [valuePanel, setValuePanel] = useState<{
    totalMinor: number | null;
    knownTotalMinor: number;
    estimated: number;
    withoutCost: number;
    items: { id: number; name: string; qty: number; valueMinor: number | null; unitCostMinor: number | null; costStatus: "known" | "estimated" | "missing" }[];
  } | null>(null);
  const [qty, setQty] = useState("");
  const [expiry, setExpiry] = useState("");
  const [reason, setReason] = useState("");
  const purchase = useDurablePurchaseAttempt(detail?.item.id ?? null);
  const savedPurchase = purchase.attempt ? purchaseDocument(purchase.attempt.command.body) : null;
  const movementKind = savedPurchase ? "in" : kind;
  const savedText = (field: string, draft: string) => savedPurchase ? String(savedPurchase[field] ?? "") : draft;
  const movementLocked = busy || !!purchase.attempt;

  const today = useMemo(() => {
    const now = new Date();
    const local = new Date(now.getTime() - now.getTimezoneOffset() * 60000);
    return local.toISOString().slice(0, 10);
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const response = await fetch("/api/inventory", { cache: "no-store" });
      const payload = await response.json().catch(() => null);
      if (!response.ok || !payload || !Array.isArray(payload.items)) {
        throw new Error(typeof payload?.message === "string" ? payload.message : "تعذّر تحميل المخزون.");
      }
      setItems((payload as { items: InventoryItemView[] }).items);
      setAlerts((payload as { alerts: Alerts }).alerts ?? { lowItems: [], expired: [], soon: [] });
      setError(null);
    } catch (loadError) {
      setItems([]);
      setAlerts({ lowItems: [], expired: [], soon: [] });
      setDetail(null);
      setError(loadError instanceof Error ? loadError.message : "تعذّر تحميل المخزون.");
    } finally {
      setLoading(false);
    }
  }, []);

  /* قيمة المخزون (من مستودع الوكيل الآخر) — للمدير وحده، وتُجلب عند طلبه لا
     مع كل تحميل: رقمٌ ماليٌّ ثقيل لا يحتاجه من يفتح الشاشة ليرى رصيدًا. */
  const loadValue = useCallback(async () => {
    try {
      const response = await fetch("/api/inventory/value", { cache: "no-store" });
      if (!response.ok) {
        const payload = await response.json().catch(() => null);
        setValuePanel(null);
        setMessage(payload?.message ?? "تعذّر حساب قيمة المخزون.");
        return;
      }
      setValuePanel(await response.json());
    } catch {
      setValuePanel(null);
      setMessage("تعذّر الاتصال بالخادم.");
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const openDetail = useCallback(async (id: number) => {
    setDetail(null);
    setKind("out");
    setQty("");
    setExpiry("");
    setReason("");
    setUnitCost("");
    setSupplierId("");
    setSupplierDue("");
    try {
      const response = await fetch(`/api/inventory/${id}`, { cache: "no-store" });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload?.message ?? "تعذّر فتح البند.");
      setDetail(payload as Detail);
    } catch (detailError) {
      setMessage(detailError instanceof Error ? detailError.message : "تعذّر فتح البند.");
    }
  }, []);

  const addItem = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy || !name.trim()) return;
    setBusy(true);
    setMessage(null);
    try {
      const response = await fetch("/api/inventory", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: name.trim(),
          category,
          unit: unit.trim() || "وحدة",
          minLevel: Number(minLevel) || 0,
        }),
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload?.message ?? "تعذّر الإنشاء.");

      /* إضافة حركة افتتاحية إذا تم تحديد كمية أولية — (INV-AUDIT) ونتيجتها تُقرأ: رصيدٌ
         افتتاحي لم يُسجَّل لا يُعلن «تم بنجاح» فيُكتشف يوم الصرف. */
      let openingFailed: string | null = null;
      if (initialQty && Number(initialQty) > 0 && payload?.id) {
        const opening = await fetch(`/api/inventory/${payload.id}/movements`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            kind: "in",
            qty: Number(initialQty),
            expiryDate: initialExpiry || null,
            reason: "رصيد افتتاحي عند الإنشاء",
          }),
        }).catch(() => null);
        if (!opening || !opening.ok) {
          const detail = opening ? await opening.json().catch(() => null) : null;
          openingFailed = detail?.message ?? "تعذّر الاتصال.";
        }
      }

      setShowAdd(false);
      setName("");
      setMinLevel("3");
      setInitialQty("");
      setInitialExpiry("");
      setMessage(openingFailed
        ? `أُنشئ البند، لكن الرصيد الافتتاحي لم يُسجَّل (${openingFailed}) — سجّله «إدخال» من تفاصيل البند.`
        : "تم إنشاء البند بنجاح.");
      await load();
    } catch (addError) {
      setMessage(addError instanceof Error ? addError.message : "تعذّر الإنشاء.");
    } finally {
      setBusy(false);
    }
  };

  const submitPurchase = async (document?: Record<string, unknown>) => {
    if (!detail || movementInFlight.current) return;
    movementInFlight.current = true;
    setBusy(true);
    setMessage(null);
    try {
      const result = await purchase.run(document);
      if (!result || result.kind === "busy") return;
      if (result.kind !== "settled") { setMessage(result.message); return; }
      const receipt = result.receipt;
      if (receipt.status === "rejected") {
        // Only a persisted matching terminal rejection unlocks correction.
        const original = purchaseDocument(result.attempt.command.body)!;
        setKind("in"); setQty(String(original.qty ?? "")); setExpiry(String(original.expiryDate ?? ""));
        setUnitCost(String(original.unitCost ?? "")); setSupplierId(String(original.supplierPartyId ?? ""));
        setSupplierDue(String(original.supplierDueDate ?? "")); setReason(String(original.reason ?? ""));
        purchase.consume(result.attempt);
        setMessage(receipt.message);
        return;
      }
      // Retire before refresh; a later failed read cannot resubmit this purchase.
      purchase.consume(result.attempt);
      setQty(""); setExpiry(""); setUnitCost(""); setReason(""); setSupplierId(""); setSupplierDue("");
      const success = receipt.payableCreated
        ? "تم تسجيل الإدخال وسُجّلت فاتورة المورّد في المستحقات."
        : "تم تسجيل حركة المخزون بنجاح.";
      setMessage(success);
      await Promise.all([load(), openDetail(receipt.itemId)]);
      // load/openDetail report their own read failures; no write retry follows.
    } finally { movementInFlight.current = false; setBusy(false); }
  };

  const addMovement = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy || movementInFlight.current || purchase.attempt || !detail || !qty) return;
    const document = {
      kind, qty: Number(qty), expiryDate: kind === "in" && expiry ? expiry : null,
      unitCost: kind === "in" && unitCost.trim() !== "" ? unitCost : undefined,
      supplierPartyId: kind === "in" && supplierId ? Number(supplierId) : undefined,
      supplierDueDate: kind === "in" && supplierId && supplierDue ? supplierDue : undefined,
      reason: reason.trim() || null,
    };
    if (kind === "in") {
      if (!detail.item.isActive) { setMessage("البند موقوف؛ أعد تفعيله قبل الشراء."); return; }
      if (supplierId && (suppliersError || !suppliers.some(supplier => supplier.isActive && String(supplier.id) === supplierId))) {
        setMessage("تحقّق من اختيار مورّد نشط قبل الشراء."); return;
      }
      await submitPurchase(document); return;
    }
    movementInFlight.current = true;
    setBusy(true); setMessage(null);
    try {
      const response = await fetch(`/api/inventory/${detail.item.id}/movements`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(document),
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload?.message ?? "تعذّر تسجيل الحركة.");
      setQty(""); setExpiry(""); setUnitCost(""); setReason(""); setSupplierId(""); setSupplierDue("");
      setMessage("تم تسجيل حركة المخزون بنجاح.");
      await Promise.all([load(), openDetail(detail.item.id)]);
    } catch (moveError) { setMessage(moveError instanceof Error ? moveError.message : "تعذّر تسجيل الحركة."); }
    finally { movementInFlight.current = false; setBusy(false); }
  };

  const nearestExpiry = (id: number): string | null => {
    const expiries = alerts.expired
      .filter((a) => a.itemId === id)
      .map((a) => a.expiryDate)
      .concat(alerts.soon.filter((a) => a.itemId === id).map((a) => a.expiryDate));
    return expiries.length ? expiries.sort()[0] : null;
  };

  const filteredItems = useMemo(() => {
    return items.filter((item) => {
      const matchCat = activeCategory === "all" || item.category === activeCategory;
      const status = stockStatus(item.balance, item.minLevel);
      const matchStatus = statusFilter === "all" || status === statusFilter;
      const matchSearch =
        !search.trim() ||
        item.name.toLowerCase().includes(search.toLowerCase().trim()) ||
        itemCategoryLabel(item.category).toLowerCase().includes(search.toLowerCase().trim());
      return matchCat && matchStatus && matchSearch;
    });
  }, [items, activeCategory, statusFilter, search]);

  const healthSummary = useMemo(
    () => calculateInventoryHealth(items, alerts.expired.length, alerts.soon.length),
    [items, alerts],
  );

  return (
    <div className="mx-auto max-w-6xl px-4 py-6 pb-24">
      <PageHeader
        title="إدارة المخزون والمستهلكات السنية"
        subtitle="تتبع دقيق للمواد، حركة الوارد والصرف، وتنبيهات الصلاحية وحد الطلب التلقائية"
        links={[
          { href: "/inventory", label: "المخزون", current: true },
          ...(integrationEnabled
            ? [
                ...(!isCanonical || session?.isOwner === true || canonicalCaps.has("inventory.requests.view")
                  ? [{ href: "/inventory/procurement", label: "طلبات شراء المواد" }]
                  : []),
                ...(isCanonical
                  ? session?.isOwner === true || canonicalCaps.has("inventory.custody.view")
                    ? [{ href: "/inventory/custody", label: "عهد المواد للأطباء" }]
                    : []
                  : ["admin", "doctor"].includes(session?.role ?? "")
                    ? [{ href: "/inventory/custody", label: "عهد المواد للأطباء" }]
                    : []),
                ...(isCanonical && (session?.isOwner === true || canonicalCaps.has("inventory.references.view"))
                  ? [{ href: "/inventory/procurement/setup", label: "تهيئة المواد والمواقع" }]
                  : []),
              ]
            : []),
          ...(isAdmin ? [{ href: "/inventory/review", label: "التقييم والطباعة · English" }] : []),
        ]}
      >
        {isCanonical ? null : (
          <button
            onClick={() => setShowAdd((v) => !v)}
            className="rounded-xl bg-navy-800 px-4 py-2 text-xs font-bold text-white shadow-xs transition-opacity hover:opacity-90"
          >
            {showAdd ? "✕ إغلاق النموذج" : "+ إضافة مادة جديدة للمخزن"}
          </button>
        )}
      </PageHeader>

      {message ? (
        <div className="mb-4 rounded-xl border border-sky-200 bg-sky-50 px-4 py-2.5 text-xs font-bold text-sky-800">
          {message}
        </div>
      ) : null}
      {error ? (
        <div className="mb-4 rounded-xl border border-red-200 bg-red-50 px-4 py-2.5 text-xs font-bold text-red-700">
          {error}
        </div>
      ) : null}

      {/*
        * قيمة المخزون (من مستودع الوكيل الآخر) — للمدير وحده: ما في الرفّ من مال،
        * مشتقّة بالمتوسّط المرجّح من أثمان الشراء. وتُفتح بزرٍّ لا تُحمَّل دائمًا:
        * رقمٌ ماليّ لا يحتاجه من يفتح الشاشة ليرى رصيدًا وتكفيه الأرصدة.
        */}
      {isAdmin ? (
        <div className="mb-5 rounded-2xl border-2 border-emerald-600/30 bg-emerald-50/50 p-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-extrabold text-emerald-900">قيمة ما في المخزن</h3>
              <p className="text-[11px] text-slate-500">
                قيمةٌ مشتقّة بالمتوسّط المرجّح من أثمان الشراء المسجَّلة مع الإدخال
                {valuePanel ? ` — ${valuePanel.items.length} بندًا` : ""}
              </p>
            </div>
            {valuePanel ? (
              <p className="text-2xl font-black text-emerald-700">
                {valuePanel.totalMinor === null ? "التقييم غير مكتمل" : formatMoney(valuePanel.totalMinor, base)}
                {valuePanel.totalMinor === null ? <span className="block text-xs">القيمة المعلومة فقط: {formatMoney(valuePanel.knownTotalMinor, base)} · {valuePanel.estimated} بند تقديري</span> : null}
                {valuePanel.withoutCost > 0 ? (
                  <span className="mr-2 align-middle text-[11px] font-bold text-amber-700">
                    {valuePanel.withoutCost} بندًا بلا ثمنٍ مسجَّل — تُعدّ وتُقال
                  </span>
                ) : null}
              </p>
            ) : (
              <button type="button" onClick={() => void loadValue()}
                className="rounded-xl bg-emerald-600 px-4 py-2 text-xs font-extrabold text-white hover:bg-emerald-700">
                احسب قيمة المخزون
              </button>
            )}
          </div>
          {valuePanel && valuePanel.items.length > 0 ? (
            <details className="mt-2">
              <summary className="cursor-pointer text-[11px] font-bold text-emerald-800">
                البنود الأعلى قيمة
              </summary>
              <ul className="mt-2 divide-y divide-slate-100">
                {valuePanel.items.slice(0, 10).map((item) => (
                  <li key={item.id} className="flex items-center justify-between gap-2 py-1.5 text-xs">
                    <span className="font-bold text-slate-700">{item.name}</span>
                    <span className="flex items-center gap-2">
                      <span className="text-[10px] text-slate-400">{fmt(item.qty)} وحدة</span>
                      <span className="font-extrabold tabular-nums text-slate-700">
                        {item.valueMinor === null ? "تكلفة مجهولة" : formatMoney(item.valueMinor, base)}
                        {item.costStatus === "estimated" ? " (تقديرية)" : ""}
                      </span>
                      {item.unitCostMinor == null ? (
                        <span className="rounded-md border border-amber-200 bg-amber-50 px-1.5 text-[10px] font-bold text-amber-700">بلا ثمن</span>
                      ) : null}
                    </span>
                  </li>
                ))}
              </ul>
            </details>
          ) : null}
        </div>
      ) : null}

      {/* مؤشر صحة وكفاءة المخزون السني */}
      <div className="mb-5 rounded-2xl border border-slate-200 bg-white p-4 shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-3">
          <div className="flex items-center gap-2">
            <span className="text-xl">🩺</span>
            <div>
              <h3 className="text-sm font-extrabold text-navy-900">مؤشر أمان وصحة المخزون السني</h3>
              <p className="text-[11px] text-slate-500">تقييم سريري فوري لمستوى وفرة المواد الاستهلاكية وسلامة تواريخ الصلاحية</p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <span className="text-xs font-bold text-slate-600">معدل السلامة:</span>
            {loading ? (
              <span className="rounded-full border border-slate-200 bg-slate-100 px-3 py-1 text-xs font-extrabold text-slate-600">
                جارٍ التحقق…
              </span>
            ) : error ? (
              <span className="rounded-full border border-red-300 bg-red-100 px-3 py-1 text-xs font-extrabold text-red-800">
                تعذّر التحقق من الحالة
              </span>
            ) : (
              <span className={`rounded-full px-3 py-1 text-xs font-extrabold ${
                healthSummary.healthScore >= 80 ? "bg-emerald-100 text-emerald-800 border border-emerald-300"
                  : healthSummary.healthScore >= 50 ? "bg-amber-100 text-amber-800 border border-amber-300"
                  : "bg-red-100 text-red-800 border border-red-300"
              }`}>
                {healthSummary.healthScore}% {healthSummary.healthScore >= 80 ? "آمن ومكتمل" : healthSummary.healthScore >= 50 ? "تحذير: نقص مواد" : "خطر نفاد مواد أساسية"}
              </span>
            )}
          </div>
        </div>
        <div className="grid grid-cols-2 gap-2 pt-3 sm:grid-cols-4">
          <div className="rounded-xl bg-slate-50 p-2.5 text-center">
            <p className="text-lg font-extrabold text-navy-900">{loading || error ? "—" : healthSummary.totalItems}</p>
            <p className="text-[10px] font-bold text-slate-500">إجمالي المواد</p>
          </div>
          <div className={`rounded-xl p-2.5 text-center ${!loading && !error && healthSummary.outOfStockCount > 0 ? "bg-red-50 text-red-800" : loading || error ? "bg-slate-50 text-slate-500" : "bg-emerald-50 text-emerald-800"}`}>
            <p className="text-lg font-extrabold">{loading || error ? "—" : healthSummary.outOfStockCount}</p>
            <p className="text-[10px] font-bold">مواد نافدة (صفر)</p>
          </div>
          <div className={`rounded-xl p-2.5 text-center ${!loading && !error && healthSummary.lowStockCount > 0 ? "bg-amber-50 text-amber-800" : "bg-slate-50 text-slate-600"}`}>
            <p className="text-lg font-extrabold">{loading || error ? "—" : healthSummary.lowStockCount}</p>
            <p className="text-[10px] font-bold">تحت حد الطلب</p>
          </div>
          <div className={`rounded-xl p-2.5 text-center ${!loading && !error && healthSummary.expiredCount > 0 ? "bg-red-50 text-red-800 font-bold" : "bg-slate-50 text-slate-600"}`}>
            <p className="text-lg font-extrabold">{loading || error ? "—" : healthSummary.expiredCount}</p>
            <p className="text-[10px] font-bold">دفعات منتهية الصلاحية</p>
          </div>
        </div>
      </div>

      {/* نموذج إضافة بند جديد */}
      {showAdd ? (
        <form onSubmit={addItem} className="mb-5 rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-extrabold text-navy-900">+ إضافة مادة / مستهلك جديد للمخزن</h3>
            <div className="flex items-center gap-1.5">
              <span className="text-[11px] font-bold text-slate-500">🚀 اختيار سريع:</span>
              <select
                onChange={(e) => {
                  const val = e.target.value;
                  if (!val) return;
                  const preset = DENTAL_SUPPLY_PRESETS.find((p) => p.name === val);
                  if (preset) {
                    setName(preset.name);
                    setCategory(preset.category);
                    setUnit(preset.unit);
                    setMinLevel(String(preset.minLevel));
                  }
                }}
                className="rounded-lg border border-slate-200 bg-slate-50 px-2 py-1 text-xs font-bold text-navy-800 outline-none"
              >
                <option value="">-- قوالب المواد السنية الشائعة --</option>
                {DENTAL_SUPPLY_PRESETS.map((p) => (
                  <option key={p.name} value={p.name}>
                    {p.name} ({p.unit})
                  </option>
                ))}
              </select>
            </div>
          </div>
          <div className="grid gap-3 sm:grid-cols-2 md:grid-cols-3">
            <label className="text-xs">
              <span className="mb-1 block font-bold text-slate-700">اسم المادة أو البند *</span>
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                required
                className="w-full rounded-xl border border-slate-200 px-3 py-2 text-xs outline-none focus:border-navy-800"
                placeholder="مثال: حشوة كمبوزيت A2"
              />
            </label>
            <label className="text-xs">
              <span className="mb-1 block font-bold text-slate-700">التصنيف *</span>
              <select
                value={category}
                onChange={(e) => setCategory(e.target.value)}
                className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs outline-none focus:border-navy-800"
              >
                {CATEGORIES.filter((c) => c.key !== "all").map((c) => (
                  <option key={c.key} value={c.key}>
                    {c.icon} {c.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="text-xs">
              <span className="mb-1 block font-bold text-slate-700">وحدة القياس</span>
              <input
                value={unit}
                onChange={(e) => setUnit(e.target.value)}
                className="w-full rounded-xl border border-slate-200 px-3 py-2 text-xs outline-none focus:border-navy-800"
                placeholder="علبة / سرنجة / كيس / طقم"
              />
            </label>
            <label className="text-xs">
              <span className="mb-1 block font-bold text-slate-700">حد الطلب (تنبيه عند الوصول له)</span>
              <input
                value={minLevel}
                onChange={(e) => setMinLevel(e.target.value)}
                inputMode="decimal"
                className="w-full rounded-xl border border-slate-200 px-3 py-2 text-xs outline-none focus:border-navy-800"
                placeholder="3"
              />
            </label>
            <label className="text-xs">
              <span className="mb-1 block font-bold text-slate-700">الكمية الافتتاحية الحالية</span>
              <input
                value={initialQty}
                onChange={(e) => setInitialQty(e.target.value)}
                inputMode="decimal"
                className="w-full rounded-xl border border-slate-200 px-3 py-2 text-xs outline-none focus:border-navy-800"
                placeholder="0"
              />
            </label>
            <label className="text-xs">
              <span className="mb-1 block font-bold text-slate-700">تاريخ الصلاحية الافتتاحي</span>
              <input
                type="date"
                value={initialExpiry}
                onChange={(e) => setInitialExpiry(e.target.value)}
                className="w-full rounded-xl border border-slate-200 px-3 py-2 text-xs outline-none focus:border-navy-800"
              />
            </label>
          </div>
          <div className="mt-3 flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowAdd(false)}
              className="rounded-xl border border-slate-200 px-4 py-2 text-xs font-bold text-slate-600"
            >
              إلغاء
            </button>
            <button
              type="submit"
              disabled={busy || !name.trim()}
              className="rounded-xl bg-navy-800 px-5 py-2 text-xs font-bold text-white transition-opacity hover:opacity-90 disabled:opacity-40"
            >
              حفظ البند في المخزن
            </button>
          </div>
        </form>
      ) : null}

      {/* التنبيهات الذكية */}
      {alerts.expired.length > 0 || alerts.soon.length > 0 || alerts.lowItems.length > 0 ? (
        <section className="mb-5 grid gap-3 md:grid-cols-3">
          {alerts.expired.length > 0 ? (
            <div className="rounded-2xl border border-red-200 bg-red-50 p-3.5 text-xs">
              <p className="font-extrabold text-red-700">🚨 دفعات منتهية الصلاحية: {alerts.expired.length}</p>
              <ul className="mt-1.5 space-y-1 text-red-700">
                {alerts.expired.slice(0, 3).map((a) => (
                  <li key={a.batchId}>
                    • <span className="font-bold">{a.itemName}</span> — انتهت {a.expiryDate} (متبقي {fmt(a.remaining)})
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          {alerts.soon.length > 0 ? (
            <div className="rounded-2xl border border-amber-200 bg-amber-50 p-3.5 text-xs">
              <p className="font-extrabold text-amber-700">
                ⚠️ تقارب الانتهاء (خلال {EXPIRY_SOON_DAYS} يوم): {alerts.soon.length}
              </p>
              <ul className="mt-1.5 space-y-1 text-amber-800">
                {alerts.soon.slice(0, 3).map((a) => (
                  <li key={a.batchId}>
                    • <span className="font-bold">{a.itemName}</span> — {a.expiryDate} (متبقي {fmt(a.remaining)})
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          {alerts.lowItems.length > 0 ? (
            <div className="rounded-2xl border border-sky-200 bg-sky-50 p-3.5 text-xs">
              <p className="font-extrabold text-sky-800">📉 تحت حد الطلب: {alerts.lowItems.length}</p>
              <ul className="mt-1.5 space-y-1 text-sky-800">
                {alerts.lowItems.slice(0, 3).map((i) => (
                  <li key={i.id}>
                    • <span className="font-bold">{i.name}</span> — المتبقي {fmt(i.balance)} (الحد {fmt(i.minLevel)})
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </section>
      ) : null}

      {/* شريط الفلترة والبحث والتصنيفات */}
      <div className="mb-4 space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          {/* تبويبات الأقسام */}
          <div className="flex flex-wrap items-center gap-1">
            {CATEGORIES.map((cat) => {
              const count =
                cat.key === "all"
                  ? items.length
                  : items.filter((i) => i.category === cat.key).length;
              const isSelected = activeCategory === cat.key;
              return (
                <button
                  key={cat.key}
                  type="button"
                  onClick={() => setActiveCategory(cat.key)}
                  className={`rounded-xl px-3 py-1.5 text-xs font-bold transition-all ${
                    isSelected
                      ? "bg-navy-800 text-white shadow-xs"
                      : "bg-white text-slate-600 hover:bg-slate-100 border border-slate-200"
                  }`}
                >
                  <span className="ml-1">{cat.icon}</span>
                  {cat.label} ({count})
                </button>
              );
            })}
          </div>

          <div className="flex items-center gap-2">
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as "all" | StockStatus)}
              className="rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs font-bold text-slate-700 outline-none"
            >
              <option value="all">كل الحالات ({items.length})</option>
              <option value="ok">متوفر</option>
              <option value="low">تحت حد الطلب</option>
              <option value="out">منتهي (نفد)</option>
            </select>

            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="🔍 بحث في المواد والمستهلكات…"
              className="w-full sm:w-60 rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs outline-none focus:border-navy-800"
            />
          </div>
        </div>
      </div>

      {/* جدول بنود المخزون */}
      <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xs">
        {loading ? (
          <p className="p-8 text-center text-xs text-slate-400">جارٍ التحميل…</p>
        ) : error ? (
          <div role="alert" className="p-8 text-center text-xs text-red-700 space-y-3">
            <p className="font-bold">تعذّر تحميل بيانات المخزون من قاعدة البيانات — لا يُعتبر الرصيد صفرًا أو المخزن فارغًا.</p>
            <button
              type="button"
              onClick={() => void load()}
              className="rounded-xl border border-red-200 bg-red-50 px-4 py-1.5 text-xs font-bold text-red-800 hover:bg-red-100"
            >
              إعادة المحاولة
            </button>
          </div>
        ) : items.length === 0 ? (
          <p className="p-8 text-center text-xs text-slate-400">
            لا توجد مواد مسجلة بالمخزن بعد.
          </p>
        ) : filteredItems.length === 0 ? (
          <p className="p-8 text-center text-xs text-slate-400">
            لا توجد نتائج مطابقة للبحث أو التصنيف المحدد.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-right text-xs">
              <thead>
                <tr className="border-b border-slate-100 bg-slate-50/80 font-bold text-slate-500">
                  <th className="px-4 py-3">المادة / البند</th>
                  <th className="px-4 py-3">التصنيف</th>
                  <th className="px-4 py-3">الرصيد الفعلي</th>
                  <th className="px-4 py-3">حد الطلب</th>
                  <th className="px-4 py-3">الحالة</th>
                  <th className="px-4 py-3">أقرب صلاحية</th>
                  <th className="px-4 py-3 text-center">إجراء</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredItems.map((item) => {
                  const expiry = nearestExpiry(item.id);
                  const expiryClass = expiry ? expiryState(expiry, today) : null;
                  const currentStatus = stockStatus(item.balance, item.minLevel);
                  const isSelected = detail?.item.id === item.id;

                  return (
                    <tr
                      key={item.id}
                      onClick={() => void openDetail(item.id)}
                      className={`cursor-pointer transition-colors hover:bg-slate-50/80 ${
                        isSelected ? "bg-navy-50/60" : item.isActive ? "" : "opacity-50"
                      }`}
                    >
                      <td className="px-4 py-3 font-extrabold text-navy-900">{item.name}</td>
                      <td className="px-4 py-3 text-slate-600">{itemCategoryLabel(item.category)}</td>
                      <td className="px-4 py-3 font-black text-navy-900">
                        {fmt(item.balance)} <span className="text-[11px] font-normal text-slate-500">{item.unit}</span>
                      </td>
                      <td className="px-4 py-3 text-slate-500">{fmt(item.minLevel)}</td>
                      <td className="px-4 py-3">
                        <span
                          className={`rounded-lg border px-2 py-0.5 text-[11px] font-bold ${
                            STATUS_CLASS[currentStatus]
                          }`}
                        >
                          {STOCK_STATUS_LABEL[currentStatus]}
                        </span>
                      </td>
                      <td
                        className={`px-4 py-3 ${
                          expiryClass === "expired"
                            ? "font-extrabold text-red-600"
                            : expiryClass === "soon"
                            ? "font-bold text-amber-600"
                            : "text-slate-600"
                        }`}
                      >
                        {expiry ?? "—"}
                      </td>
                      <td className="px-4 py-3 text-center">
                        <button
                          type="button"
                          className="rounded-lg border border-slate-200 px-2.5 py-1 text-[11px] font-bold text-navy-800 hover:bg-white shadow-2xs"
                        >
                          سجل الحركات
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* لوحة تفاصيل البند المفتوح وتسجيل الحركات */}
      {detail ? (
        <section className="mt-5 rounded-2xl border border-navy-800 bg-white p-5 shadow-lg">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3">
            <div>
              <div className="flex items-center gap-2">
                <h3 className="text-base font-extrabold text-navy-900">{detail.item.name}</h3>
                <span className="rounded-lg bg-slate-100 px-2 py-0.5 text-xs font-bold text-slate-600">
                  {itemCategoryLabel(detail.item.category)}
                </span>
              </div>
              <p className="mt-0.5 text-xs text-slate-500">
                الرصيد الفعلي الحالي: <span className="font-extrabold text-navy-900">{fmt(detail.item.balance)} {detail.item.unit}</span>
                {detail.item.minLevel > 0 ? ` · حد الطلب: ${fmt(detail.item.minLevel)}` : ""}
              </p>
            </div>
            <button
              onClick={() => setDetail(null)}
              className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100"
            >
              ✕ إغلاق
            </button>
          </div>

          <div className="mt-4 grid gap-6 md:grid-cols-2">
            {/* نموذج تسجيل حركة جديدة */}
            <form onSubmit={addMovement} className="space-y-3 rounded-xl bg-slate-50 p-4 border border-slate-200">
              <h4 className="text-xs font-extrabold text-navy-900">تسجيل حركة جديدة على البند</h4>
              {purchase.attempt ? (
                <div role="status" data-testid="purchase-recovery" className="space-y-2 rounded-xl border border-amber-300 bg-amber-50 p-3 text-xs">
                  <p>{purchase.attempt.phase === "sending" ? "جارٍ إرسال طلب الشراء المحفوظ…" : PURCHASE_UNCERTAIN}</p>
                  <p>مرجع الطلب: <bdi>{purchase.attempt.command.key}</bdi></p>
                  <button type="button" onClick={() => void submitPurchase()} disabled={busy || !purchase.ready || purchase.attempt.phase === "sending"}
                    className="rounded-lg bg-navy-800 px-3 py-2 font-bold text-white disabled:opacity-40">إعادة محاولة الشراء المحفوظ</button>
                </div>
              ) : null}
              {purchase.error ? <div role="alert" className="text-xs text-red-700">
                <p>{purchase.error}</p><button type="button" onClick={() => void purchase.refresh()} className="underline">إعادة فحص الحفظ الآمن</button>
              </div> : null}
              <fieldset disabled={movementLocked} className="space-y-3">
              <div className="grid grid-cols-3 gap-1">
                {(["out", "in", "adjust"] as const).map((k) => (
                  <button
                    key={k}
                    type="button"
                    onClick={() => setKind(k)}
                    className={`rounded-xl py-1.5 text-xs font-bold transition-all ${
                      movementKind === k
                        ? "bg-navy-800 text-white shadow-xs"
                        : "bg-white text-slate-600 border border-slate-200"
                    }`}
                  >
                    {MOVEMENT_LABEL[k]}
                  </button>
                ))}
              </div>

              <div className="grid gap-2 sm:grid-cols-2">
                <label className="text-xs">
                  <span className="mb-1 block font-bold text-slate-700">
                    الكمية ({detail.item.unit}) *
                  </span>
                  <input
                    type="number"
                    min="0.001"
                    step="any"
                    value={savedText("qty", qty)}
                    onChange={(e) => setQty(e.target.value)}
                    required
                    className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs"
                  />
                </label>

                {movementKind === "in" ? (
                  <>
                  <label className="text-xs">
                    <span className="mb-1 block font-bold text-slate-700">تاريخ الصلاحية</span>
                    <input
                      type="date"
                      value={savedText("expiryDate", expiry)}
                      onChange={(e) => setExpiry(e.target.value)}
                      className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs"
                    />
                  </label>
                  {/* ثمن الوحدة (من مستودع الوكيل الآخر): يدخل مع الشراء وحده،
                      والقيمة كلها مشتقّة منه بالمتوسّط المرجّح. وتركُه فارغًا
                      يعمل كما كان — بندٌ بلا ثمنٍ يُعدّ في «بلا ثمنٍ مسجّل». */}
                  <label className="text-xs">
                    <span className="mb-1 block font-bold text-slate-700">
                      ثمن الوحدة للشراء {isAdmin ? "" : "(اختياري)"}
                    </span>
                    <input
                      value={savedText("unitCost", unitCost)}
                      onChange={(e) => setUnitCost(e.target.value)}
                      inputMode="decimal"
                      dir="ltr"
                      placeholder="مثال: 2500"
                      className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs tabular-nums"
                    />
                    <span className="mt-1 block text-[10px] text-slate-400">
                      بالعملة الأساسية لحظة الشراء — تركُه فارغًا يبقي البند بلا قيمة محسوبة.
                    </span>
                  </label>
                  {canBill ? (
                    <>
                      <label className="text-xs">
                        <span className="mb-1 block font-bold text-slate-700">المورّد (اختياري)</span>
                        <select
                          value={savedText("supplierPartyId", supplierId)}
                          onChange={(e) => setSupplierId(e.target.value)}
                          aria-label="المورّد"
                          className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs"
                        >
                          <option value="">بلا فاتورة مورّد</option>
                          {suppliers.filter((s) => s.isActive).map((s) => (
                            <option key={s.id} value={s.id}>{s.name}</option>
                          ))}
                        </select>
                        {suppliersError ? (
                          <span role="alert" className="mt-1 block text-[10px] font-bold text-red-600">
                            تعذّر تحميل قائمة الموردين؛ أعد المحاولة قبل ربط فاتورة مورد.
                          </span>
                        ) : null}
                        <span className="mt-1 block text-[10px] text-slate-400">
                          اختياره يسجّل فاتورته في المستحقات (الثمن × الكمية) — فلا تُدخل مرتين.
                        </span>
                      </label>
                      {savedText("supplierPartyId", supplierId) ? (
                        <label className="text-xs">
                          <span className="mb-1 block font-bold text-slate-700">استحقاق فاتورة المورّد</span>
                          <input
                            type="date"
                            value={savedText("supplierDueDate", supplierDue)}
                            onChange={(e) => setSupplierDue(e.target.value)}
                            className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs"
                          />
                        </label>
                      ) : null}
                    </>
                  ) : null}
                  </>
                ) : null}

                <label className="text-xs sm:col-span-2">
                  <span className="mb-1 block font-bold text-slate-700">
                    {movementKind === "adjust" ? "سبب التسوية (إلزامي) *" : "السبب أو الملاحظة"}
                  </span>
                  <input
                    value={savedText("reason", reason)}
                    onChange={(e) => setReason(e.target.value)}
                    required={movementKind === "adjust"}
                    placeholder={
                      movementKind === "out"
                        ? "مثال: استهلاك عيادة أو علاج مريض"
                        : movementKind === "in"
                        ? "مثال: فاتورة شراء رقم #123"
                        : "مثال: نقص بعد الجرد الدوري"
                    }
                    className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs"
                  />
                </label>
              </div>

              <button
                type="submit"
                disabled={movementLocked || !qty || (movementKind === "in" && !purchase.ready) || (movementKind === "adjust" && !reason.trim())}
                className="w-full rounded-xl bg-navy-800 py-2 text-xs font-bold text-white transition-opacity hover:opacity-90 disabled:opacity-40"
              >
                تأكيد وقيد الحركة
              </button>
              </fieldset>
            </form>

            {/* سجل الحركات والدفعات */}
            <div className="space-y-3">
              <h4 className="text-xs font-extrabold text-navy-900">
                سجل الحركات السابقة ({detail.movements.length})
              </h4>
              <div className="max-h-64 space-y-2 overflow-y-auto pr-1">
                {detail.movements.length === 0 ? (
                  <p className="text-center text-xs text-slate-400 py-4">لا توجد حركات مسجلة بعد</p>
                ) : (
                  detail.movements.map((m) => (
                    <div
                      key={m.id}
                      className="flex items-center justify-between gap-2 rounded-xl border border-slate-100 bg-white p-2.5 text-xs"
                    >
                      <div>
                        <div className="flex items-center gap-1.5">
                          <span
                            className={`rounded-md px-1.5 py-0.5 text-[10px] font-bold ${
                              m.kind === "in"
                                ? "bg-emerald-50 text-emerald-700"
                                : m.kind === "out"
                                ? "bg-amber-50 text-amber-700"
                                : "bg-blue-50 text-blue-700"
                            }`}
                          >
                            {MOVEMENT_LABEL[m.kind]}
                          </span>
                          <span className="font-extrabold text-navy-900">
                            {m.kind === "out" ? "-" : "+"}
                            {fmt(m.qty)} {detail.item.unit}
                          </span>
                        </div>
                        {m.reason ? <p className="mt-0.5 text-[11px] text-slate-500">{m.reason}</p> : null}
                      </div>
                      <div className="text-left text-[11px] text-slate-400">
                        <p>{friendlyDateLong(m.createdAt.slice(0, 10))}</p>
                        <p>{m.createdBy}</p>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>
        </section>
      ) : null}
    </div>
  );
}
