import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  createAppointment: vi.fn(), updateAppointmentSchedule: vi.fn(),
  createNextSession: vi.fn(), confirmBookingRequest: vi.fn(),
  requireSession: vi.fn(),
}));
vi.mock("@/lib/db", () => ({
  ...mocks,
  AppointmentConflictError: class extends Error {
    constructor(message: string, public suggestion: string | null = null) { super(message); }
  },
  CLINIC_TIME_ZONE: "Asia/Aden",
  getSettings: async () => ({ "clinic.chairs": "2" }),
  listAppointmentsByDate: async () => [],
  listParties: async () => [],
  appointmentById: async () => ({ id: 1, status: "booked", scheduledDate: "2035-01-01", scheduledTime: "10:00", durationMinutes: 30 }),
}));
vi.mock("@/lib/session", () => ({ requireSession: mocks.requireSession }));
vi.mock("@/lib/settings", () => ({ chairCount: () => 2 }));
vi.mock("@/lib/schedule", async () => import("../lib/schedule"));
vi.mock("@/lib/reminders", async () => import("../lib/reminders"));

import { AppointmentConflictError } from "@/lib/db";
import { POST as create } from "../app/api/appointments/route";
import { PATCH as update } from "../app/api/appointments/[id]/route";
import { POST as next } from "../app/api/visits/[id]/next/route";
import { PATCH as confirm } from "../app/api/booking-requests/[id]/route";

const context = { params: Promise.resolve({ id: "1" }) };
const request = (action?: string) => new Request("http://localhost/api/appointments", {
  method: "POST", body: JSON.stringify({ patientId: 1, date: "2035-01-01", time: "10:00", action }),
});

beforeEach(() => { vi.resetAllMocks(); mocks.requireSession.mockResolvedValue({ id: 1 }); });

describe("transactional scheduling conflicts", () => {
  const cases = [
    { name: "create", call: () => create(request()), write: mocks.createAppointment },
    { name: "reschedule", call: () => update(request("reschedule"), context), write: mocks.updateAppointmentSchedule },
    { name: "next session", call: () => next(request(), context), write: mocks.createNextSession },
    { name: "booking confirmation", call: () => confirm(request("confirm"), context), write: mocks.confirmBookingRequest },
  ];
  for (const { name, call, write } of cases) {
    it(`${name} returns 409 when the fresh transactional check loses the race`, async () => {
      write.mockRejectedValue(new AppointmentConflictError("Synthetic conflict", "10:30"));
      const response = await call();
      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({ message: "Synthetic conflict", suggestion: "10:30" });
      expect(write).toHaveBeenCalledOnce();
    });
    it(`${name} keeps unexpected failures as 500`, async () => {
      write.mockRejectedValue(new Error("Synthetic database failure"));
      expect((await call()).status).toBe(500);
    });
    it(`${name} requires authentication before a write`, async () => {
      mocks.requireSession.mockResolvedValue(null);
      expect((await call()).status).toBe(401);
      expect(write).not.toHaveBeenCalled();
    });
  }
});
