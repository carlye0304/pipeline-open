import { createRuntimeCommand } from "@t3tools/client-runtime/state/runtime";
import * as Effect from "effect/Effect";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";

import * as MobilePreferences from "../persistence/mobile-preferences";
import * as Runtime from "../lib/runtime";
import { appAtomRegistry } from "./atom-registry";

type PreferencesUpdate =
  | Partial<MobilePreferences.Preferences>
  | {
      readonly transform: (
        current: MobilePreferences.Preferences,
      ) => Partial<MobilePreferences.Preferences>;
    };

interface PreferenceEdits {
  readonly confirmed: MobilePreferences.Preferences | null;
  readonly pending: ReadonlyArray<{ readonly update: PreferencesUpdate }>;
}

export function createMobilePreferencesState(
  runtime: Atom.AtomRuntime<MobilePreferences.MobilePreferencesStore>,
) {
  const storedPreferencesAtom = runtime
    .atom(
      MobilePreferences.MobilePreferencesStore.pipe(
        Effect.flatMap((store) => store.load),
        Effect.catch((error) =>
          Effect.logWarning("Could not load mobile preferences.", error).pipe(
            Effect.as<MobilePreferences.Preferences>({}),
          ),
        ),
      ),
    )
    .pipe(Atom.keepAlive, Atom.withLabel("mobile:preferences:stored"));

  const editsAtom = Atom.make<PreferenceEdits>({ confirmed: null, pending: [] }).pipe(
    Atom.keepAlive,
    Atom.withLabel("mobile:preferences:edits"),
  );

  const preferencesAtom = Atom.make((get) => {
    const stored = get(storedPreferencesAtom);
    const { confirmed, pending } = get(editsAtom);
    return AsyncResult.map(stored, (preferences) => {
      const current = { ...preferences, ...confirmed };
      // A pending pick can depend on a theme whose import just failed.
      for (const { update } of pending) {
        const patch = "transform" in update ? update.transform(current) : update;
        Object.assign(current, patch);
      }
      return current;
    });
  }).pipe(Atom.keepAlive, Atom.withLabel("mobile:preferences"));

  const save = Effect.fn("MobilePreferencesState.save")(function* (
    update: PreferencesUpdate,
    registry: AtomRegistry.AtomRegistry,
  ) {
    const store = yield* MobilePreferences.MobilePreferencesStore;
    const edit = { update };
    return yield* Effect.acquireUseRelease(
      Effect.sync(() =>
        registry.update(editsAtom, (state) => ({ ...state, pending: [...state.pending, edit] })),
      ),
      () => ("transform" in update ? store.update(update.transform) : store.savePatch(update)),
      (_, exit) =>
        Effect.sync(() =>
          registry.update(editsAtom, (state) => ({
            confirmed:
              exit._tag === "Success" ? { ...state.confirmed, ...exit.value } : state.confirmed,
            pending: state.pending.filter((entry) => entry !== edit),
          })),
        ),
    );
  });

  // One command gives every caller its own settled result, even when saves overlap.
  const savePreferences = createRuntimeCommand(runtime, {
    label: "mobile:preferences:save",
    execute: save,
  });

  return { preferencesAtom, save, savePreferences } as const;
}

const mobilePreferencesRuntime = Atom.runtime(Runtime.layer);
const mobilePreferencesState = createMobilePreferencesState(mobilePreferencesRuntime);

export const mobilePreferencesAtom = mobilePreferencesState.preferencesAtom;
export const saveMobilePreferences = mobilePreferencesState.savePreferences;
export const usageLimitsShowUsedAtom = Atom.make((get): boolean | null => {
  const preferences = get(mobilePreferencesAtom);
  if (!AsyncResult.isSuccess(preferences) || preferences.waiting) return null;
  return preferences.value.usageLimitsShowUsed === true;
});

export function resizeImageAttachmentsFromPreferences(
  preferences: MobilePreferences.Preferences | undefined,
): boolean {
  return preferences?.resizeImageAttachments !== false;
}

export async function loadResizeImageAttachments(): Promise<boolean> {
  const current = appAtomRegistry.get(mobilePreferencesAtom);
  if (AsyncResult.isSuccess(current) && !current.waiting) {
    return resizeImageAttachmentsFromPreferences(current.value);
  }
  const loaded = await Runtime.runtime
    .runPromise(
      MobilePreferences.MobilePreferencesStore.pipe(Effect.flatMap((store) => store.load)),
    )
    .catch(() => undefined);
  return resizeImageAttachmentsFromPreferences(loaded);
}
