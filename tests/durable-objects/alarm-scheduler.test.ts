import { describe, expect, it } from "vitest";

import {
  ensurePollingAlarm,
  POLL_INTERVAL_MS,
  runPollingAlarm,
  scheduleNextPollingAlarm,
  START_ALARM_DELAY_MS,
} from "../../src/durable-objects/alarm-scheduler";

const NOW = 1_800_000_000_000;

describe("alarm scheduler", () => {
  it("keeps an existing alarm", async () => {
    const storage = createFakeAlarmStorage({ alarmTime: NOW + 10_000 });

    await ensurePollingAlarm({
      now: () => NOW,
      storage,
    });

    expect(storage.calls).toEqual(["getAlarm"]);
  });

  it("bootstraps an alarm when no alarm exists", async () => {
    const storage = createFakeAlarmStorage({ alarmTime: null });

    await ensurePollingAlarm({
      now: () => NOW,
      storage,
    });

    expect(storage.calls).toEqual(["getAlarm", `setAlarm:${NOW + START_ALARM_DELAY_MS}`]);
  });

  it("schedules the next polling alarm 10 seconds later", async () => {
    const storage = createFakeAlarmStorage({ alarmTime: null });

    const alarmTime = await scheduleNextPollingAlarm({
      now: () => NOW,
      storage,
    });

    expect(POLL_INTERVAL_MS).toBe(10_000);
    expect(alarmTime).toBe(NOW + POLL_INTERVAL_MS);
    expect(storage.calls).toEqual([`setAlarm:${NOW + POLL_INTERVAL_MS}`]);
  });

  it("schedules the next alarm before polling", async () => {
    const calls: string[] = [];

    await runPollingAlarm({
      now: () => NOW,
      poll: async () => {
        calls.push("poll");
      },
      recordPollFailure: () => {
        calls.push("recordPollFailure");
      },
      storage: {
        setAlarm: async (alarmTime) => {
          calls.push(`setAlarm:${toTimestamp(alarmTime)}`);
        },
      },
    });

    expect(calls).toEqual([`setAlarm:${NOW + POLL_INTERVAL_MS}`, "poll"]);
  });

  it("records a poll failure without rejecting", async () => {
    const error = new Error("fxtwitter unavailable");
    const recordPollFailure = vi.fn();

    await expect(
      runPollingAlarm({
        now: () => NOW,
        poll: async () => {
          throw error;
        },
        recordPollFailure,
        storage: createFakeAlarmStorage({ alarmTime: null }),
      }),
    ).resolves.toBeUndefined();
    expect(recordPollFailure).toHaveBeenCalledWith(error);
  });

  it("propagates an alarm scheduling failure without polling", async () => {
    const error = new Error("storage unavailable");
    const poll = vi.fn<() => Promise<void>>();
    const recordPollFailure = vi.fn();

    await expect(
      runPollingAlarm({
        now: () => NOW,
        poll,
        recordPollFailure,
        storage: {
          setAlarm: async () => {
            throw error;
          },
        },
      }),
    ).rejects.toThrow(error);
    expect(poll).not.toHaveBeenCalled();
    expect(recordPollFailure).not.toHaveBeenCalled();
  });
});

type FakeAlarmStorage = Pick<DurableObjectStorage, "getAlarm" | "setAlarm"> & {
  calls: string[];
};

const createFakeAlarmStorage = (options: { alarmTime: number | null }): FakeAlarmStorage => {
  const calls: string[] = [];
  let alarmTime = options.alarmTime;

  return {
    calls,

    getAlarm: async () => {
      calls.push("getAlarm");
      return alarmTime;
    },

    setAlarm: async (nextAlarmTime) => {
      const nextAlarmTimeNumber = toTimestamp(nextAlarmTime);
      calls.push(`setAlarm:${nextAlarmTimeNumber}`);
      alarmTime = nextAlarmTimeNumber;
    },
  };
};

const toTimestamp = (alarmTime: number | Date): number =>
  alarmTime instanceof Date ? alarmTime.getTime() : alarmTime;
