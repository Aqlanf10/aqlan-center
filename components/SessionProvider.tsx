"use client";

import { createContext, useContext, useEffect, useRef, useState, useCallback } from "react";
import type { Role } from "@/lib/roles";
import type { DoctorPermissions } from "@/lib/doctor-permissions";
import { canonicalProjection, sameCanonicalProjection, watchCanonicalSession } from "@/lib/canonical-session-refresh";

/**
 * هوية من يستخدم البرنامج الآن.
 *
 * (P2-FIX-1) الجلسة في المتصفح كوكي HttpOnly حصراً — لا توكن في JavaScript:
 *  • الحالة تُقرأ على الخادم في التخطيط الجذري وتُمرَّر هنا (مصدر الحقيقة).
 *  • بعد التحديث (refresh) تُستعاد الحالة من الخادم عبر /api/auth/me المعتمد
 *    بالكوكي — لا يُستعاد أي شيء من localStorage، فالتخزين المحلي ليس مصدر
 *    جلسةٍ ولا دورٍ ولا صلاحيات.
 *  • لا مُمرِّر Authorization تلقائي لطلبات /api/*: طلبات المتصفح كوكيها
 *    يكفيها، وحارس الـmutations يعاملها بمسار CSRF المتصفح كاملًا.
 *  • توكن Bearer يبقى خياراً للتطبيقات الخارجية (native) عبر تدفق صريح
 *    منفصل غير المتصفح — لا يُصدر من دخول المتصفح ولا يُخزَّن في الصفحة.
 */
export interface SessionInfo {
  username: string;
  userId?: number;
  role: Role | string;
  displayName?: string;
  permissions?: DoctorPermissions | null;
  /** جلسة الهوية الموحّدة: القائمة إسقاطٌ لقدراتها الحالية، والخادم يقرّر كل عملية. */
  canonical?: boolean;
  isOwner?: boolean;
  capabilities?: string[];
  /** نطاق السجلات الحالي (عرضٌ للقائمة فقط؛ الخادم يفرضه في كل قراءة). */
  patientScope?: "none" | "own" | "all";
  appointmentScope?: "none" | "own" | "all";
  /** Proven only by the canonical session projection, never inferred from the role label. */
  linkedClinician?: boolean;
  clinicianPartyId?: number | null;
}

function recordScope(value: unknown): "none" | "own" | "all" {
  return value === "own" || value === "all" ? value : "none";
}

export const PRESET_USERS: Record<string, SessionInfo> = {
  admin: {
    username: "admin",
    role: "admin",
    displayName: "المدير العام (د. عقلان)",
  },
  doctor: {
    username: "doctor",
    role: "doctor",
    displayName: "د. أروى (أخصائي التقويم)",
  },
  reception: {
    username: "reception",
    role: "reception",
    displayName: "استقبال المركز",
  },
};

interface SessionContextType {
  session: SessionInfo | null;
  setSession: (s: SessionInfo | null) => void;
  /** (P2-FIX-1) تبديل الأدوار للمعاينة/التطوير فقط — محذوف من بناء الإنتاج. */
  switchRole: ((role: "admin" | "doctor" | "reception") => void) | null;
  logout: () => Promise<void>;
  ready: boolean;
}

const SessionContext = createContext<SessionContextType>({
  session: null,
  setSession: () => {},
  switchRole: null,
  logout: async () => {},
  ready: true,
});

/** A native top-layer hold remains interactive even if the hidden page already
 * has a native dialog open. Keep the earlier dialog mounted and do not close
 * its draft; only this new hold dialog is removed on a fresh proof. */
function CanonicalSessionHold({ onRetry }: { onRetry: () => void }) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (!dialog.open) dialog.showModal();
    return () => { if (dialog.open) dialog.close(); };
  }, []);
  return (
    <dialog ref={dialogRef} data-testid="canonical-session-hold" aria-labelledby="canonical-session-hold-title" aria-modal="true"
      dir="rtl" className="fixed inset-0 m-0 h-dvh max-h-none w-full max-w-none border-0 bg-canvas p-8 text-center text-navy-900"
      onCancel={event=>event.preventDefault()}>
      <main className="mx-auto max-w-xl pt-12">
        <h1 id="canonical-session-hold-title" className="text-xl font-bold">تعذّر التحقق من الجلسة مؤقتًا</h1>
        <p className="my-4 text-sm">أُخفيت الشاشة مؤقتًا لحماية البيانات. لا تغلق هذه الصفحة إن كان لديك تعديل غير محفوظ؛ سنبقيه هنا حتى يعود الاتصال ويُتحقق من نفس الصلاحيات.</p>
        <button type="button" className="rounded-xl bg-navy-900 px-4 py-3 text-sm font-bold text-white" onClick={onRetry}>إعادة التحقق</button>
        <button type="button" className="mt-4 block mx-auto text-sm text-slate-600" onClick={()=>{
          if (window.confirm("قد تفقد المسودة غير المحفوظة إذا غادرت الصفحة. هل تريد تسجيل الدخول من جديد؟")) window.location.assign("/login");
        }}>المغادرة وتسجيل الدخول من جديد</button>
      </main>
    </dialog>
  );
}

export function SessionProvider({ value, children }: {
  value: SessionInfo | null;
  children: React.ReactNode;
}) {
  const [session, setSessionState] = useState<SessionInfo | null>(() => value ?? null);
  const [ready, setReady] = useState(Boolean(value));
  const sessionVersionRef = useRef(0);
  const currentSessionRef = useRef<SessionInfo | null>(value ?? null);
  const [canonicalPaused, setCanonicalPaused] = useState(false);
  const [canonicalRelogin, setCanonicalRelogin] = useState(false);
  const pausedRef = useRef(false);
  const reloginRef = useRef(false);
  const retryRef = useRef<{ check: () => void; holdAndCheck: () => void } | null>(null);

  const commitSession = useCallback((next: SessionInfo | null) => {
    currentSessionRef.current = next;
    setSessionState(next);
  }, []);
  const pauseCanonical = useCallback(() => {
    if (reloginRef.current || pausedRef.current) return;
    pausedRef.current = true;
    setCanonicalPaused(true);
  }, []);
  const resumeCanonical = useCallback(() => {
    if (reloginRef.current || !pausedRef.current) return;
    pausedRef.current = false;
    setCanonicalPaused(false);
  }, []);
  const requireCanonicalRelogin = useCallback(() => {
    if (reloginRef.current) return;
    reloginRef.current = true;
    sessionVersionRef.current += 1;
    setCanonicalRelogin(true);
    commitSession(null);
    setReady(true);
  }, [commitSession]);

  const setSession = useCallback((newSession: SessionInfo | null) => {
    /* الحالة في الذاكرة فقط — لا كتابة توكن ولا جلسة في localStorage.
       (وفيها يُنظَّف أي أثر قديم من نسخ سابقة — انظر التطبيع في التركيب.) */
    sessionVersionRef.current += 1;
    commitSession(newSession);
    setReady(true);
  }, [commitSession]);

  /* (P2-FIX-1) تبديل الأدوار بلا جلسة خادم أصلًا — بقاؤه في الإنتاج يعني
     قشرةً تعرض شاشات دورٍ لم يوثّق الخادم جلسته. محصور بالتطوير/المعاينة.

     والنداء غير مشروط عمدًا: كان `useCallback` داخل ثلاثيّة، وهو نداء hook
     مشروط. يمرّ اليوم لأن Next يثبّت NODE_ENV في البناء فيصير الشرط ثابتًا —
     أي أن سلامته عرَضٌ لا ضمان، ويسقط لحظة يصير الشرط متغيّرًا. فالمشروط الآن
     **القيمة** لا النداء: الدالّة تُبنى دائمًا، ولا تُسلَّم في الإنتاج. */
  const switchRoleCallback = useCallback((roleKey: "admin" | "doctor" | "reception") => {
    const user = PRESET_USERS[roleKey];
    if (user) {
      sessionVersionRef.current += 1;
      commitSession(user);
      setReady(true);
    }
  }, [commitSession]);
  const switchRole = process.env.NODE_ENV === "production" ? null : switchRoleCallback;

  const logout = useCallback(async () => {
    try {
      await fetch("/api/auth/logout", { method: "POST", credentials: "include" });
    } catch {
      // ignore
    }
    sessionVersionRef.current += 1;
    commitSession(null);
    setReady(true);
  }, [commitSession]);

  useEffect(() => {
    /* تنظيف آثار الجلسة القديمة (P2-FIX-1): أي توكن أو هوية مخزّنة من نسخ
       سابقة يُمحى فوراً — localStorage لا يحمل جلسة بعد اليوم. */
    try {
      localStorage.removeItem("aqlan_session_token");
      localStorage.removeItem("aqlan_session_user");
    } catch {
      // ignore
    }

    if (reloginRef.current) return;
    const previous = currentSessionRef.current;
    if (previous?.canonical) {
      const before = canonicalProjection(previous), after = canonicalProjection(value);
      if (before && after && sameCanonicalProjection(before, after)) return;
      if (value) { requireCanonicalRelogin(); return; }
      // A navigation which cannot prove the existing canonical subject is a hold.
      // The live probe, not an old server payload, decides whether to resume.
      pauseCanonical(); retryRef.current?.holdAndCheck(); return;
    }
    if (value) {
      sessionVersionRef.current += 1;
      commitSession(value);
      setReady(true);
      return;
    }

    /* الاستعادة بعد التحديث من الخادم حصراً — /api/auth/me يعتمد كوكي
       HttpOnly ولا يُصدَّق أي شيء كتبه العميل في تخزينه المحلي. */
    let cancelled = false;
    const versionAtStart = sessionVersionRef.current;
    (async () => {
      try {
        const response = await fetch("/api/auth/me", {
          credentials: "include",
          cache: "no-store",
          headers: { Accept: "application/json" },
        });
        if (cancelled || sessionVersionRef.current !== versionAtStart) return;
        if (response.ok) {
          const me = (await response.json()) as {
            username?: string;
            id?: unknown;
            displayName?: string;
            role?: string;
            permissions?: DoctorPermissions | null;
            canonical?: boolean;
            isOwner?: boolean;
            capabilities?: unknown;
            patientScope?: unknown;
            appointmentScope?: unknown;
            doctorPartyId?: unknown;
          };
          if (cancelled || sessionVersionRef.current !== versionAtStart) return;
          if (me?.username && me?.role) {
            commitSession({
              username: me.username,
              displayName: me.displayName,
              role: me.role,
              isOwner: me.isOwner === true,
              permissions: me.canonical ? null : me.permissions ?? null,
              ...(me.canonical === true ? {
                canonical: true,
                userId: typeof me.id === "number" && Number.isSafeInteger(me.id) && me.id > 0 ? me.id : undefined,
                clinicianPartyId: typeof me.doctorPartyId === "number" && Number.isSafeInteger(me.doctorPartyId) && me.doctorPartyId > 0 ? me.doctorPartyId : null,
                capabilities: Array.isArray(me.capabilities) ? me.capabilities.filter((c): c is string => typeof c === "string") : [],
                patientScope: recordScope(me.patientScope),
                appointmentScope: recordScope(me.appointmentScope),
                linkedClinician: typeof me.doctorPartyId === "number" && Number.isSafeInteger(me.doctorPartyId) && me.doctorPartyId > 0,
              } : {}),
            });
          } else {
            commitSession(null);
          }
        } else {
          commitSession(null);
        }
      } catch {
        if (!cancelled && sessionVersionRef.current === versionAtStart) {
          commitSession(null);
        }
      } finally {
        if (!cancelled && sessionVersionRef.current === versionAtStart) {
          setReady(true);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [value, commitSession, pauseCanonical, requireCanonicalRelogin]);

  // Only canonical sessions get this light revalidation loop. The initial
  // server layout is already proved; no duplicated request on mount.
  useEffect(() => {
    if (!session?.canonical || reloginRef.current) return;
    const expected = canonicalProjection(session);
    if (!expected) { requireCanonicalRelogin(); return; }
    const version = sessionVersionRef.current;
    const current = () => sessionVersionRef.current === version && !reloginRef.current;
    const watch = watchCanonicalSession(expected, {
      initiallyPaused: pausedRef.current,
      onUnavailable: () => { if (current()) pauseCanonical(); },
      onResumed: () => { if (current()) resumeCanonical(); },
      onInvalid: () => { if (current()) requireCanonicalRelogin(); },
    });
    retryRef.current = watch;
    return () => { watch.stop(); if (retryRef.current === watch) retryRef.current = null; };
  }, [session, pauseCanonical, resumeCanonical, requireCanonicalRelogin]);

  return (
    <SessionContext.Provider value={{ session, setSession, switchRole, logout, ready }}>
      {canonicalRelogin ? (
        <main data-testid="canonical-session-relogin" dir="rtl" className="mx-auto max-w-xl p-8 text-center">
          <h1 role="alert" className="text-xl font-bold">انتهت الجلسة أو تغيّرت الصلاحيات</h1>
          <p className="my-4 text-sm">أُغلقت الشاشة السابقة لحماية البيانات. قد لا يكون التعديل غير المحفوظ قد وصل إلى الخادم؛ تحقّق من النتيجة بعد الدخول ولا تكرر أي إجراء دون مراجعة.</p>
          <a href="/login" className="rounded-xl bg-navy-900 px-4 py-3 text-sm font-bold text-white">تسجيل الدخول من جديد</a>
        </main>
      ) : session?.canonical ? (
        <>
          <div data-testid="canonical-session-content" style={{display: canonicalPaused ? "none" : "contents"}} inert={canonicalPaused || undefined} aria-hidden={canonicalPaused || undefined}>
            {children}
          </div>
          {canonicalPaused && <CanonicalSessionHold onRetry={() => retryRef.current?.check()} />}
        </>
      ) : children}
    </SessionContext.Provider>
  );
}

export function useSession(): SessionInfo | null {
  const context = useContext(SessionContext);
  return context.session;
}

export function useSessionActions() {
  const context = useContext(SessionContext);
  return {
    session: context.session,
    setSession: context.setSession,
    switchRole: context.switchRole,
    logout: context.logout,
    ready: context.ready,
  };
}
