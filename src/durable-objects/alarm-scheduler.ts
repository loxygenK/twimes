export const POLL_INTERVAL_MS = 10_000;
export const START_ALARM_DELAY_MS = 1_000;

type AlarmStorage = Pick<DurableObjectStorage, "getAlarm" | "setAlarm">;

export const ensurePollingAlarm = async (input: {
  now: () => number;
  storage: AlarmStorage;
}): Promise<void> => {
  const currentAlarm = await input.storage.getAlarm();
  if (currentAlarm !== null) {
    return;
  }

  await input.storage.setAlarm(input.now() + START_ALARM_DELAY_MS);
};

export const scheduleNextPollingAlarm = async (input: {
  now: () => number;
  storage: Pick<DurableObjectStorage, "setAlarm">;
}): Promise<number> => {
  const alarmTime = input.now() + POLL_INTERVAL_MS;
  await input.storage.setAlarm(alarmTime);
  return alarmTime;
};

export const runPollingAlarm = async (input: {
  now: () => number;
  poll: () => Promise<void>;
  recordPollFailure: (error: unknown) => void;
  storage: Pick<DurableObjectStorage, "setAlarm">;
}): Promise<void> => {
  await scheduleNextPollingAlarm(input);

  try {
    await input.poll();
  } catch (error) {
    input.recordPollFailure(error);
  }
};
