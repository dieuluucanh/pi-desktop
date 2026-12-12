/**
 * Renderer-only commit-message drafts (per-tab composer drafts plan step 4).
 *
 * A Source Control message must belong to the tab that typed it, not to the
 * folder both tabs happen to share. The store therefore keeps:
 *
 * ```text
 * commitDrafts:         tabId    -> destination -> draft
 * commitDraftFallback:  destination -> draft        (genuine no-tab selection)
 * ```
 *
 * The destination is the **verbatim** folder the rail resolved
 * (`railScopeFolder`). Nothing here trims, normalises, lowercases or encodes it:
 * the same string is both the draft bucket and the Git target, so two spellings
 * that `sameFolder` would consider equal still own separate drafts. Likewise
 * this module never decides whether a tab's cwd agrees with the rail — the rail
 * suppresses the box in that window (plan step 5) and never shows the project
 * fallback draft there.
 *
 * Drafts reuse the composer's revisioned record so a later async result (an AI
 * generation, a staged-context read) can be fenced against the exact draft it
 * started from. Commit messages have no attachments and no paste markers, so
 * the record always carries `NO_ATTACHMENTS` and `expandedText === text`.
 *
 * Everything in this module is pure: the store owns the maps and the tab
 * lifetime checks. Commit drafts are renderer memory only — never preferences,
 * IPC or app-state storage.
 */

import {
  createComposerDraft,
  draftMatchesSnapshot,
  withDraftSelection,
  withDraftText,
  type ComposerDraftSnapshot,
  type ComposerDraftState,
  type ComposerSelection,
} from "../session/composer-draft";

/** One owner's drafts, keyed by the exact rail destination string. */
export type CommitDraftDestinationMap = Record<string, ComposerDraftState>;

/** Every open tab's drafts, keyed by tab id and then by destination. */
export type CommitDraftTabMap = Record<string, CommitDraftDestinationMap>;

/**
 * Who owns a commit draft. A `tab` owner exists for every active tab kind
 * (session, office, web, editor, terminal); `project` is the separate fallback
 * used only when the tab selection is genuinely empty.
 */
export type CommitDraftOwner =
  | { readonly kind: "tab"; readonly tabId: string; readonly destination: string }
  | { readonly kind: "project"; readonly destination: string };

export interface CommitDraftOwnerInput {
  /**
   * The rail folder the caller already resolved. The caller only asks for an
   * owner once `railScopeFolder` produced a non-empty value; this module never
   * invents, trims or normalises one.
   */
  folder: string;
  /**
   * The active tab id resolved against the live tab table, or `null` only when
   * there is genuinely no selection. An id that no longer resolves is not a
   * selection the rail may use.
   */
  activeTabId: string | null;
}

/**
 * Resolves the draft owner for an already-eligible rail folder. The returned
 * `destination` is the input folder exactly as given.
 */
export function resolveCommitDraftOwner(input: CommitDraftOwnerInput): CommitDraftOwner {
  if (input.activeTabId === null) {
    return { kind: "project", destination: input.folder };
  }
  return { kind: "tab", tabId: input.activeTabId, destination: input.folder };
}

/**
 * The empty draft every destination starts from.
 *
 * It is created once so reading an untouched draft twice returns the same
 * revision: a caller may capture a snapshot of an initially empty box and
 * compare it later without a synthetic revision changing under it.
 */
const EMPTY_COMMIT_DRAFT: ComposerDraftState = createComposerDraft("");

/** The draft that owns one destination, or the stable empty record. */
export function commitDraftFor(
  map: CommitDraftDestinationMap | undefined,
  destination: string,
): ComposerDraftState {
  return map?.[destination] ?? EMPTY_COMMIT_DRAFT;
}

/**
 * Replaces one destination's exact message text. Identical text is a no-op;
 * a genuine change bumps the content revision through `withDraftText` and
 * leaves the record's selection at the end of the new text.
 *
 * An absent, untouched destination is not materialised for empty text, so a
 * read of `""` stays the stable empty record rather than a per-visit revision.
 */
export function withCommitDraftText(
  map: CommitDraftDestinationMap | undefined,
  destination: string,
  text: string,
): CommitDraftDestinationMap | undefined {
  const draft = commitDraftFor(map, destination);
  const next = withDraftText(draft, text);
  if (next === draft) return map;
  return { ...(map ?? {}), [destination]: next };
}

/**
 * Records one destination's textarea selection. Like the composer's selection
 * helper this never bumps a content revision, so a generation started before
 * the caret moved remains applicable.
 */
export function withCommitDraftSelection(
  map: CommitDraftDestinationMap | undefined,
  destination: string,
  selection: ComposerSelection,
): CommitDraftDestinationMap | undefined {
  const draft = commitDraftFor(map, destination);
  const next = withDraftSelection(draft, selection, draft.text);
  if (next === draft) return map;
  return { ...(map ?? {}), [destination]: next };
}

/**
 * Applies `apply` to one destination only when `base` still describes its
 * live draft (the same CAS the prompt composer uses). Returns:
 *
 *  - `null` when the draft moved on (typing, an ABA edit, a newer selection is
 *    irrelevant because selection is not a content revision) — nothing stores;
 *  - the unchanged map when the update was a no-op;
 *  - a new map with the updated destination otherwise.
 *
 * The caller supplies the lifetime fence separately; this helper is pure.
 */
export function updateCommitDraftIfCurrent(
  map: CommitDraftDestinationMap | undefined,
  destination: string,
  base: Pick<ComposerDraftSnapshot, "revision" | "attachmentRevision">,
  apply: (draft: ComposerDraftState) => ComposerDraftState,
): CommitDraftDestinationMap | undefined | null {
  const current = commitDraftFor(map, destination);
  if (!draftMatchesSnapshot(current, base)) return null;
  const next = apply(current);
  if (next === current) return map;
  return { ...(map ?? {}), [destination]: next };
}

/** The read seam over the store's two maps. */
export interface CommitDraftStoreSlice {
  commitDrafts: CommitDraftTabMap;
  commitDraftFallback: CommitDraftDestinationMap;
}

/** The draft an owner currently shows, or the stable empty record. */
export function commitDraftForOwner(
  state: CommitDraftStoreSlice,
  owner: CommitDraftOwner,
): ComposerDraftState {
  return owner.kind === "tab"
    ? commitDraftFor(state.commitDrafts[owner.tabId], owner.destination)
    : commitDraftFor(state.commitDraftFallback, owner.destination);
}
