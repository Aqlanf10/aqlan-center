import { afterEach, expect, it, vi } from "vitest";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

it("importing Today audio from the shared shell does not read or write storage", async () => {
  const getItem = vi.fn((key: string) => key === "clinic_sound_alerts" ? "false" : "0.25");
  const setItem = vi.fn();
  vi.stubGlobal("window", {});
  vi.stubGlobal("localStorage", { getItem, setItem });
  const { audioAlerts } = await import("../lib/audio-alerts");
  expect(getItem).not.toHaveBeenCalled();
  expect(setItem).not.toHaveBeenCalled();
  audioAlerts.playArrival();
  expect(audioAlerts.isEnabled()).toBe(false);
  expect(audioAlerts.getVolume()).toBe(0.25);
  expect(getItem.mock.calls).toEqual([["clinic_sound_alerts"], ["clinic_sound_volume"]]);
  expect(setItem).not.toHaveBeenCalled();
  audioAlerts.setEnabled(true);
  expect(setItem.mock.calls).toEqual([["clinic_sound_alerts", "true"]]);
});

it("sound preferences remain usable when device storage is unavailable", async () => {
  const denied = () => { throw new Error("Storage denied"); };
  vi.stubGlobal("window", {});
  vi.stubGlobal("localStorage", { getItem: denied, setItem: denied });
  const { audioAlerts } = await import("../lib/audio-alerts");
  audioAlerts.setEnabled(false);
  audioAlerts.setVolume(0.4);
  expect(audioAlerts.isEnabled()).toBe(false);
  expect(audioAlerts.getVolume()).toBe(0.4);
});
