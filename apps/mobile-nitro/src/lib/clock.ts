import { minuteTick } from "@t3tools/client-runtime/clock";
import { useSyncExternalStore } from "react";

/** Epoch ms floored to the minute, advancing each wall-clock minute. */
export function useNowMinuteMs(): number {
  const minute = useSyncExternalStore(minuteTick.subscribe, minuteTick.getSnapshot);
  return Date.parse(`${minute}:00Z`);
}
