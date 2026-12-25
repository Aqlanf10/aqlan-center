import { createElement, type DependencyList, type EffectCallback } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppShell } from "../components/AppShell";

// Exercise the real shell's clock effect without adding a DOM test dependency.
// Other hooks keep React's implementation; effects are mounted explicitly below.
const view = vi.hoisted(() => ({
  path: "/finance",
  session: { username: "clock-test", role: "cashier" } as {
    username: string;
    role: string;
    canonical?: boolean;
    isOwner?: boolean;
    linkedClinician?: boolean;
    capabilities?: string[];
    patientScope?: "none" | "own" | "all";
    appointmentScope?: "none" | "own" | "all";
  },
}));
const clock = vi.hoisted(() => ({
  value: { date: "", time: "" },
  effects: [] as { run: EffectCallback; deps: DependencyList | undefined }[],
}));
vi.mock("react", async (importOriginal) => {
  const react = await importOriginal<typeof import("react")>();
  return {
    ...react,
    useEffect: (run: EffectCallback, deps?: DependencyList) => { clock.effects.push({ run, deps }); },
    useState: (initial: unknown) => {
      if (initial && typeof initial === "object" && "date" in initial && "time" in initial) {
        return [clock.value, (value: typeof clock.value) => { clock.value = value; }];
      }
      return react.useState(initial);
    },
  };
});
vi.mock("next/navigation", () => ({ usePathname: () => view.path, useRouter: () => ({}) }));
vi.mock("../components/SessionProvider", () => ({
  useSessionActions: () => ({ session: view.session, logout: vi.fn() }),
}));
vi.mock("../components/GlobalSearchModal", () => ({ GlobalSearchModal: () => null }));
vi.mock("../components/QuickAppointmentModal", () => ({ QuickAppointmentModal: () => null }));
vi.mock("../components/QuickPatientModal", () => ({ QuickPatientModal: () => null }));
vi.mock("../components/ShortcutsHelpModal", () => ({ ShortcutsHelpModal: () => null }));
vi.mock("../components/AiStaffChatModal", () => ({ AiStaffChatModal: () => null }));

function renderShell(clinicTimeZone: string) {
  clock.effects = [];
  const html = renderToStaticMarkup(createElement(AppShell, { clinicTimeZone, children: "clinic content" }));
  return { html, effect: clock.effects[0] };
}

beforeEach(() => {
  clock.value = { date: "", time: "" };
  view.path = "/finance";
  view.session = { username: "clock-test", role: "cashier" };
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe.each(["UTC", "America/Los_Angeles", "Asia/Tokyo"])("header clock with viewer timezone %s", (viewerZone) => {
  beforeEach(() => { vi.stubEnv("TZ", viewerZone); });

  it.each([
    ["2026-10-01T22:26:00Z", "٠١:٢٦ ص"],
    ["2026-10-02T00:01:00Z", "٠٣:٠١ ص"],
  ])("shows the clinic's Friday when the incident instant is %s", (instant, expectedTime) => {
    vi.setSystemTime(new Date(instant));
    const { html, effect } = renderShell("Asia/Aden");
    // Server/first client render stay identical; the clock appears after mounting.
    expect(html).not.toContain("الجمعة، ٢ أكتوبر");
    const cleanup = effect.run();
    expect(clock.value).toEqual({ date: "الجمعة، ٢ أكتوبر", time: expectedTime });
    const mountedHtml = renderShell("Asia/Aden").html;
    expect(mountedHtml).toContain("الجمعة، ٢ أكتوبر");
    expect(mountedHtml).toContain(expectedTime);
    expect(vi.getTimerCount()).toBe(1);
    if (typeof cleanup === "function") cleanup();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("honors a non-default configured zone instead of the Aden fallback", () => {
    vi.setSystemTime(new Date("2026-10-01T22:26:00Z"));
    const cleanup = renderShell("America/New_York").effect.run();
    expect(clock.value).toEqual({ date: "الخميس، ١ أكتوبر", time: "٠٦:٢٦ م" });
    if (typeof cleanup === "function") cleanup();
  });

  it.each([
    ["Asia/Aden", "2026-10-01T20:59:50Z"],
    ["America/New_York", "2026-10-02T03:59:50Z"],
  ])("rolls both day and minute together at midnight in %s", (clinicZone, instant) => {
    vi.setSystemTime(new Date(instant));
    const cleanup = renderShell(clinicZone).effect.run();
    expect(clock.value).toEqual({ date: "الخميس، ١ أكتوبر", time: "١١:٥٩ م" });
    vi.advanceTimersByTime(30_000);
    expect(clock.value).toEqual({ date: "الجمعة، ٢ أكتوبر", time: "١٢:٠٠ ص" });
    vi.advanceTimersByTime(60_000);
    expect(clock.value).toEqual({ date: "الجمعة، ٢ أكتوبر", time: "١٢:٠١ ص" });
    if (typeof cleanup === "function") cleanup();
    vi.advanceTimersByTime(60_000);
    expect(clock.value.time).toBe("١٢:٠١ ص");
  });
});

it("restarts the clock effect when the server-supplied timezone changes", () => {
  vi.setSystemTime(new Date("2026-10-01T22:26:00Z"));
  const first = renderShell("Asia/Aden").effect;
  expect(first.deps).toEqual(["Asia/Aden"]);
  const firstCleanup = first.run();
  if (typeof firstCleanup === "function") firstCleanup();
  const next = renderShell("America/New_York").effect;
  expect(next.deps).toEqual(["America/New_York"]);
  const cleanup = next.run();
  expect(clock.value).toEqual({ date: "الخميس، ١ أكتوبر", time: "٠٦:٢٦ م" });
  expect(vi.getTimerCount()).toBe(1);
  if (typeof cleanup === "function") cleanup();
});

function desktopLinks(html: string) {
  const nav = html.match(/<nav aria-label="شاشات الهوية الموحّدة"[^>]*>(.*?)<\/nav>/s)?.[1];
  expect(nav).toBeDefined();
  return Array.from(nav?.matchAll(/href="([^"]+)"/g) ?? [], ([, href]) => href);
}

describe("classic layout with canonical identity", () => {
  it("preserves the original desktop and phone navigation and uses registered pages only", () => {
    view.session = { username: "fixture-owner", role: "admin", canonical: true, isOwner: true, linkedClinician: true };
    view.path = "/visits";
    const { html } = renderShell("Asia/Aden");
    const links = desktopLinks(html);
    expect(links.slice(0, 4)).toEqual(["/visits", "/appointments", "/patients", "/my-work"]);
    expect(links).toContain("/settings");
    expect(links).toContain("/reports/daily-clinic");
    expect(links).toContain("/reports");
    expect(links).not.toContain("/settings/users"); // accessed through Settings
    expect(links).not.toContain("/staff-access"); // bookmark, not a duplicate menu
    expect(links).not.toContain("/settings/patient-numbering"); // deep link, not a nav item
    expect(html).toContain('data-testid="owner-role-badge"');
    expect(html).toContain("lg:flex-col print:hidden");
    expect(html).toContain("fixed inset-x-0 bottom-0");
    expect(html).toContain("المزيد");
    expect(html).toContain("clinic content");
    expect(html).not.toContain("بحث عن مريض أو شاشة");
    expect(html).not.toContain("إجراء سريع");
    expect(html).toContain('href="/account"');
  });

  it("uses explicit scope and capabilities even for an admin-labelled non-owner", () => {
    view.session = {
      username: "fixture-staff", role: "admin", canonical: true, isOwner: false,
      capabilities: ["inventory.references.view"],
      patientScope: "none", appointmentScope: "none",
    };
    view.path = "/inventory/procurement/operations";
    const { html } = renderShell("Asia/Aden");
    expect(desktopLinks(html).sort()).toEqual(["/account", "/executive", "/inventory", "/inventory/procurement/setup"].sort());
    expect(html).toContain("هذه الشاشة لم تُنقل بعد");
    expect(html).not.toContain("clinic content");
    expect(html).not.toContain('data-testid="owner-role-badge"');
  });

  it("does not mount legacy shortcuts or fetch legacy badges for canonical sessions", () => {
    view.session = { username: "fixture-owner", role: "admin", canonical: true, isOwner: true };
    view.path = "/executive";
    const fetch = vi.fn();
    const addEventListener = vi.fn();
    vi.stubGlobal("fetch", fetch);
    vi.stubGlobal("window", { addEventListener });
    renderShell("Asia/Aden");
    const cleanups = clock.effects.map(({ run }) => run());
    vi.advanceTimersByTime(120_000);
    expect(addEventListener).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
    cleanups.forEach((fn) => { if (typeof fn === "function") fn(); });
  });
});
