import type { ExtensionWorkingState } from "../../../shared/extension-ui";

/**
 * The dot's work-ownership contract: a non-null working message the extension
 * has not hidden. Deliberately matches `extensionWorkingForTab`
 * (Escape/busy routing); it does not add WorkingBar's `frames: []` term.
 */
export function extensionOwnsWork(working: ExtensionWorkingState | null | undefined): boolean {
  return working?.message != null && working.visible !== false;
}
