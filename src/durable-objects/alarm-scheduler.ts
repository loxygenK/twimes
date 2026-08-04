const POLL_INTERVAL_MS = 10_000;
const START_ALARM_DELAY_MS = 1_000;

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

export const runPollingAlarm = async (input: {
  now: () => number;
  poll: () => Promise<void>;
  recordPollFailure: (error: unknown) => void;
  storage: Pick<DurableObjectStorage, "setAlarm">;
}): Promise<void> => {
  await input.storage.setAlarm(input.now() + POLL_INTERVAL_MS);

  try {
    await input.poll();
  } catch (error) {
    input.recordPollFailure(error);
  }
};
