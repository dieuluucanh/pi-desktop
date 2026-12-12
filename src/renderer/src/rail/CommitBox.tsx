/**
 * The commit box.
 *
 * The composer is the tallest fixed thing in a 320 px column, so it is shaped
 * around frequency: the message and the button are used constantly, amend
 * occasionally, the identity almost never.
 *
 * ```text
 *  ┌ textarea, grows to 10 rem ─────────┐
 *  │ 0 / 20000 · Ada <ada@…> [global] ⋯ │  meta row
 *  │ [ Commit ]                         │  full width
 *  └────────────────────────────────────┘
 * ```
 *
 * The `⋯` list is **inline**, like the rail strip's reorder menu: a portal popup
 * in this column clips and steals pointer events. It holds *Amend last commit*,
 * and whichever of *Change identity* / *Set identity* applies.
 *
 * The **sparkle** in the textarea's top-right corner asks the model for a
 * message; the chevron beside it picks the model. Both are app-native (no
 * extension, no session), the input is the *staged* diff only, and the result
 * lands in the composer — the user still presses Commit. A draft is never
 * replaced without a confirmation, and nothing here stages anything (that is the
 * `/commit` vs `/commit -a` rule).
 *
 * The three rules that keep it honest:
 *
 *  - **The button says what it will do.** With nothing staged but changes
 *    present it reads *Stage all and commit* and stages first, so the click
 *    never means something the label did not say.
 *  - **Amend prefills HEAD's whole message.** `--amend -F -` replaces the
 *    message, so prefilling only the subject would silently drop a body.
 *  - **The identity form is repo-local and opt-in.** Writing `.git/config` is a
 *    deliberate act behind a checkbox; the global hint is shown as text and
 *    never executed on the user's behalf.
 */

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { ChevronDown, Ellipsis, Loader2, Sparkles } from "lucide-react";
import { Button } from "../ui/button";
import { ConfirmDialog } from "../ui/confirm-dialog";
import { COMMIT_MESSAGE_MAX_HEIGHT_PX, useAutoGrowTextarea } from "../ui/auto-grow";
import { CommitModelMenu } from "./CommitModelMenu";
import { RailMenuItem } from "./RailMenuItem";
import { useAppStore } from "../state/app-store";
import { resolveCommitDraftOwner, type CommitDraftOwner } from "../state/commit-draft";
import { gitWriteBlockReason, gitWritesBlocked } from "./changes-view";
import {
  commitBlockedNotice,
  commitReadiness,
  identitySummary,
  messageCount,
  primaryActionLabel,
} from "./commit-view";

export interface CommitBoxProps {
  /** The folder the rail is showing. */
  projectPath: string;
  /**
   * Who owns this draft. The Source Control panel resolves it from the rail's
   * destination and the active tab; a standalone box (tests, previews) uses the
   * project fallback for its folder, which is the same owner a genuinely empty
   * selection uses.
   */
  owner?: CommitDraftOwner;
}

export function CommitBox({ projectPath, owner }: CommitBoxProps) {
  // The destination is both the draft bucket and the Git target. The resolver
  // never normalises it: two spellings that `sameFolder` treats as equal still
  // own separate drafts.
  const ownerValue = owner ?? resolveCommitDraftOwner({ folder: projectPath, activeTabId: null });
  const destination = ownerValue.destination;
  const ownerKey =
    ownerValue.kind === "tab" ? `tab:${ownerValue.tabId}:${destination}` : `project:${destination}`;
  const snapshot = useAppStore((state) => state.git[destination]);
  // A missing/unavailable snapshot renders no textarea at all. Readiness is a
  // dependency of the selection restore so a later available snapshot for the
  // *same* owner still restores the saved range; ordinary refreshes keep this
  // boolean true and must not re-apply it.
  const snapshotAvailable = snapshot?.available === true;
  const runGitAction = useAppStore((state) => state.runGitAction);
  const loadHeadCommitMessage = useAppStore((state) => state.loadHeadCommitMessage);
  const generateCommitMessage = useAppStore((state) => state.generateCommitMessage);
  const cancelCommitMessage = useAppStore((state) => state.cancelCommitMessage);
  const generation = useAppStore((state) => state.commitGenerationFor(ownerValue));
  const modelChoice = useAppStore((state) => state.prefs.commitMessage.model);
  const message = useAppStore((state) => state.commitDraftFor(ownerValue).text);
  const writeCommitDraft = useAppStore((state) => state.writeCommitDraft);
  const setCommitDraftSelection = useAppStore((state) => state.setCommitDraftSelection);
  const applyCommitDraftText = useAppStore((state) => state.applyCommitDraftText);
  const commitDraftSnapshot = useAppStore((state) => state.commitDraftSnapshot);
  const captureDraftLifetime = useAppStore((state) => state.captureDraftLifetime);

  const messageRef = useRef<HTMLTextAreaElement | null>(null);
  // A deferred HEAD prefill or generation result must do nothing after the box
  // has remounted for another owner.
  const mountedRef = useRef(true);
  // Amend is transient local state (it resets on remount), but its async
  // prefill must see the current value without waiting for a re-render.
  const amendRef = useRef(false);
  // The message grows with its content up to a cap, then scrolls. The box is
  // still non-resizable: a drag would be overwritten by the next keystroke.
  useAutoGrowTextarea(messageRef, message, COMMIT_MESSAGE_MAX_HEIGHT_PX);
  const [amend, setAmend] = useState(false);
  const [busy, setBusy] = useState(false);
  const [identityOpen, setIdentityOpen] = useState(false);
  const [optionsOpen, setOptionsOpen] = useState(false);
  const optionsTrigger = useRef<HTMLButtonElement | null>(null);
  const [modelMenuOpen, setModelMenuOpen] = useState(false);
  const modelTrigger = useRef<HTMLButtonElement | null>(null);
  // "Replace the current commit message?" — only when the box already has a draft.
  const [replaceOpen, setReplaceOpen] = useState(false);
  const closeModelMenu = useCallback(() => setModelMenuOpen(false), []);
  const [consent, setConsent] = useState(false);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Restore the owner's saved selection after the textarea has the draft value,
  // without focusing it. A remount (owner or destination change) must not steal
  // the keyboard from the session. `setSelectionRange` is silent, so there is no
  // input event to write the new DOM's default range back.
  //
  // The textarea only exists while the folder's snapshot is available, so a
  // box that mounts before Git answers has a null ref here; `snapshotAvailable`
  // re-runs the effect when it arrives (and after an unavailable→available
  // flap). A normal snapshot refresh leaves the boolean true, so it cannot
  // reset a range the user has since moved.
  useLayoutEffect(() => {
    const textarea = messageRef.current;
    if (!textarea) return;
    const draft = useAppStore.getState().commitDraftFor(ownerValue);
    const limit = textarea.value.length;
    const start = Math.max(0, Math.min(draft.selection.start, limit));
    const end = Math.max(0, Math.min(draft.selection.end, limit));
    textarea.setSelectionRange(start, end);
    // `ownerKey` is the identity of this box's draft (tab + destination);
    // reading the record through the store keeps the object out of the deps.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ownerKey, snapshotAvailable]);

  // Escape closes the options list and hands focus back to its trigger, so a
  // keyboard user is never stranded in a list they cannot see.
  useEffect(() => {
    if (!optionsOpen) return;
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      setOptionsOpen(false);
      optionsTrigger.current?.focus();
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [optionsOpen]);

  // Nothing to commit from a folder git cannot serve.
  if (!snapshot?.available) return null;

  // An active (or unverifiable) operation blocks every write here: committing,
  // amending, auto-staging and saving identity. The draft and a running
  // generation survive; the generation can still be cancelled.
  const blocked = gitWritesBlocked(snapshot);
  const blockReason = gitWriteBlockReason(snapshot);

  /** The live reason a write is blocked, or null when it may proceed. */
  const liveBlockReason = (): string | null => {
    const live = useAppStore.getState().git[destination];
    return gitWritesBlocked(live) ? gitWriteBlockReason(live) : null;
  };

  const identity = snapshot.repo?.identity ?? null;
  const readiness = commitReadiness(snapshot, message, identity);
  const count = messageCount(message);
  const label = primaryActionLabel(snapshot, amend);
  const summary = identity ? identitySummary(identity) : null;
  const generating = generation?.phase === "running";
  const modelLabel = modelChoice
    ? `${modelChoice.provider}/${modelChoice.id}`
    : "Default mode model";

  // `generateCommitMessage` owns the context read, the prompt and the request;
  // this is only the paint: a success fills the box, a failure leaves the draft.
  const runGeneration = async (): Promise<void> => {
    // Revalidate the live Git guard at the actual start path. The sparkle's own
    // click checks it, but the replace confirmation is deferred: an operation
    // can begin while that dialog is open, and confirming it must not launch a
    // generation into a read-only rail. Cancel stays available for a live run.
    const blockedReason = liveBlockReason();
    if (blockedReason) {
      toast.warning(blockedReason);
      return;
    }
    // Capture the origin before awaiting. The owner/destination, the exact
    // draft revision and (for a tab) its lifetime all belong to the click. A
    // late result can neither land in another owner's draft nor clear or
    // overwrite a newer one.
    const capturedOwner = ownerValue;
    const base = commitDraftSnapshot(capturedOwner);
    const lifetime =
      capturedOwner.kind === "tab" ? captureDraftLifetime(capturedOwner.tabId) : undefined;
    const result = await generateCommitMessage(capturedOwner);
    // A box that unmounted (tab switch, owner remount, rail collapse) never
    // applies text in the background and never toasts.
    if (!mountedRef.current) return;
    if (result.ok) {
      // The CAS is the last guard: if the draft moved on (typing, an ABA edit,
      // a newer run), the generated text is dropped instead of replacing the
      // user's work — and no success is claimed for a result that did not land.
      if (applyCommitDraftText(capturedOwner, base, result.message, lifetime)) {
        toast.success(`Message generated with ${result.model.provider}/${result.model.id}`);
      }
      return;
    }
    // Cancelled or superseded: a silent drop, not a failure to report.
    if (result.canceled) return;
    // A Git operation that started during the run is a state warning, the same
    // one the disabled control would have given.
    if (result.blocked) {
      toast.warning(result.error);
      return;
    }
    // The draft is the user's work, not the failed attempt's: never clear it.
    toast.error(result.error);
  };

  const startGeneration = (): void => {
    if (generating) {
      void cancelCommitMessage(ownerValue);
      return;
    }
    // A commit in flight owns the box; generating into it would race the click.
    if (busy) return;
    if (blocked) {
      toast.warning(liveBlockReason() ?? blockReason);
      return;
    }
    if (snapshot.staged.length === 0) {
      // Staged-only, like `/commit` and unlike `/commit -a`: never stage here.
      toast.warning("Stage the changes you want to commit first.");
      return;
    }
    // Replacing a draft is destructive to typed work, so it asks first (D13).
    if (message.trim().length > 0) {
      setReplaceOpen(true);
      return;
    }
    void runGeneration();
  };

  const submit = async (): Promise<void> => {
    if (busy) return;
    const blockedReason = liveBlockReason();
    if (blockedReason) {
      // The operation notice above is the explanation; the click gets the same
      // truthful sentence so a keyboard commit is not silently ignored.
      toast.warning(blockedReason);
      return;
    }
    if (!readiness.canCommit) {
      // The box spends no row on advice (2026-10-30 project-scoped rail plan): a
      // permanent "Write a commit message" beside an empty textarea is noise in a
      // 320 px column. The click is where the missing thing actually matters, so
      // that is where it is explained, as a notification.
      const notice = commitBlockedNotice(snapshot, message, identity);
      if (notice) toast.warning(notice);
      // No identity configured: also open the form, since the toast names a menu
      // the user would otherwise have to find.
      if (!identity) setIdentityOpen(true);
      return;
    }
    // Everything the operation needs to know about its origin is captured
    // before the first await: the owner/destination, the exact text, its
    // revision (for the success CAS) and the tab lifetime. A later switch,
    // remount or close cannot redirect this commit or let it clear another
    // owner's message.
    const capturedOwner = ownerValue;
    const submittedMessage = message;
    const base = commitDraftSnapshot(capturedOwner);
    const capturedAmend = amend;
    const lifetime =
      capturedOwner.kind === "tab" ? captureDraftLifetime(capturedOwner.tabId) : undefined;
    setBusy(true);
    try {
      // The label promised to stage first when nothing was staged yet.
      if (snapshot.staged.length === 0 && snapshot.changed.length > 0) {
        const staged = await runGitAction(destination, {
          kind: "stage",
          paths: snapshot.changed.map((file) => file.path),
        });
        // A failed stage must not be followed by a commit of the old index.
        if (!staged.ok) return;
      }
      const result = await runGitAction(destination, {
        kind: "commit",
        message: submittedMessage,
        amend: capturedAmend,
      });
      if (result.ok) {
        // A committed message belongs to the commit, not to the next one. The
        // CAS clears only this origin's message when it is still the text that
        // was submitted; typing, an ABA edit or a newer owner keeps its draft.
        // The lifetime fence makes this safe even after the box unmounted.
        applyCommitDraftText(capturedOwner, base, "", lifetime);
        if (mountedRef.current) {
          setAmend(false);
          amendRef.current = false;
        }
      }
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  };

  const onAmendChange = async (next: boolean): Promise<void> => {
    const blockedReason = liveBlockReason();
    if (blockedReason) {
      toast.warning(blockedReason);
      return;
    }
    setAmend(next);
    amendRef.current = next;
    setOptionsOpen(false);
    if (!next) return;
    // The prefill is deferred and therefore may land after the box remounted,
    // amend was released, or the user kept typing. Capture the origin and its
    // revision, then apply only if all three still hold.
    const capturedOwner = ownerValue;
    const base = commitDraftSnapshot(capturedOwner);
    const lifetime =
      capturedOwner.kind === "tab" ? captureDraftLifetime(capturedOwner.tabId) : undefined;
    const head = await loadHeadCommitMessage(destination);
    if (!mountedRef.current || !amendRef.current) return;
    if (head !== null) applyCommitDraftText(capturedOwner, base, head, lifetime);
  };

  const saveIdentity = async (): Promise<void> => {
    if (!consent || busy) return;
    const blockedReason = liveBlockReason();
    if (blockedReason) {
      toast.warning(blockedReason);
      return;
    }
    setBusy(true);
    try {
      const result = await runGitAction(destination, {
        kind: "set-identity",
        name: name.trim(),
        email: email.trim(),
      });
      if (result.ok) {
        setIdentityOpen(false);
        setConsent(false);
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-1.5 px-3 pt-2" data-testid="commit-box">
      {/* The control is inside the textarea's corner, so the text keeps clear of
          it with `pr-12` (two icon buttons) rather than a second row. */}
      <div className="relative">
        <textarea
          ref={messageRef}
          aria-label="Commit message"
          placeholder="Commit message"
          rows={2}
          value={message}
          onChange={(event) => {
            const value = event.target.value;
            const selection = {
              start: event.target.selectionStart ?? value.length,
              end: event.target.selectionEnd ?? value.length,
            };
            // Text and selection are one owned draft; neither is local state,
            // so a remount restores both and another tab can never see them.
            writeCommitDraft(ownerValue, value);
            setCommitDraftSelection(ownerValue, selection);
          }}
          onSelect={(event) => {
            const element = event.currentTarget;
            setCommitDraftSelection(ownerValue, {
              start: element.selectionStart ?? 0,
              end: element.selectionEnd ?? 0,
            });
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
              event.preventDefault();
              void submit();
            }
            if (event.key === "Escape") {
              // Escape gives the keyboard back to the session; it never discards
              // what the user typed.
              event.currentTarget.blur();
            }
          }}
          className="w-full resize-none overflow-y-auto rounded-sm border border-line bg-sunken px-2 py-1 pr-12 text-xs text-ink outline-none focus:border-accent"
        />
        <div className="absolute right-1 top-1 flex items-center gap-0.5">
          <Button
            size="icon-sm"
            variant="ghost"
            data-testid="commit-generate"
            aria-label={generating ? "Cancel commit message generation" : "Generate commit message"}
            // A commit in flight owns the box, and a cancellable run is never
            // disabled: the second click is the abort. Without a live run, an
            // operation blocks starting a new generation.
            disabled={busy || (blocked && !generating)}
            title={
              generating
                ? "Cancel the generation that is running"
                : blocked
                  ? blockReason
                  : `Generate from staged changes (${modelLabel})`
            }
            onClick={startGeneration}
          >
            {generating ? (
              <Loader2
                className="size-3 animate-spin"
                aria-hidden
                data-testid="commit-generate-spinner"
              />
            ) : (
              <Sparkles className="size-3" aria-hidden />
            )}
          </Button>
          <Button
            ref={modelTrigger}
            size="icon-sm"
            variant="ghost"
            data-testid="commit-model"
            aria-label="Commit message model"
            aria-expanded={modelMenuOpen}
            aria-controls="commit-model-menu"
            onClick={() => setModelMenuOpen((open) => !open)}
          >
            <ChevronDown className="size-3" aria-hidden />
          </Button>
        </div>
      </div>

      {/* In flow, never a portal: a popup in this 320 px column clips. */}
      {modelMenuOpen ? (
        <CommitModelMenu
          projectPath={destination}
          onClose={closeModelMenu}
          returnFocusTo={modelTrigger}
        />
      ) : null}

      {/* Meta row: how long the message is, who it is attributed to, options. */}
      <div className="flex items-center gap-2 text-[11px] text-ink-faint">
        <span data-testid="commit-counter" className={count.over ? "text-danger" : undefined}>
          {count.text}
        </span>
        {summary ? (
          <span
            className="flex min-w-0 flex-1 items-center gap-1"
            data-testid="commit-identity"
            title={`${summary.label} — ${summary.sourceNote}`}
          >
            <span className="min-w-0 flex-1 truncate">{summary.label}</span>
          </span>
        ) : (
          <span className="min-w-0 flex-1 truncate" data-testid="commit-identity">
            No identity
          </span>
        )}
        <button
          ref={optionsTrigger}
          type="button"
          className="shrink-0 rounded-xs px-1 text-ink-faint hover:bg-raised hover:text-ink"
          aria-label="Commit options"
          aria-expanded={optionsOpen}
          aria-controls="commit-options"
          onClick={() => setOptionsOpen((open) => !open)}
        >
          <Ellipsis className="size-3" aria-hidden />
        </button>
      </div>

      {/*
        Inline, not a portal popup: this column is 320 px wide, so a floating menu
        clips and steals pointer events (the branch list made the same call).
      */}
      {optionsOpen ? (
        <div
          className="flex flex-col gap-0.5 rounded-sm border border-line bg-raised/40 p-1"
          id="commit-options"
          role="menu"
          data-testid="commit-options"
        >
          <RailMenuItem
            role="menuitemcheckbox"
            checked={amend}
            ariaLabel="Amend last commit"
            onSelect={() => void onAmendChange(!amend)}
          >
            Amend last commit
          </RailMenuItem>
          <RailMenuItem
            ariaLabel={identity ? "Change identity" : "Set identity"}
            onSelect={() => {
              const blockedReason = liveBlockReason();
              if (blockedReason) {
                toast.warning(blockedReason);
                return;
              }
              setOptionsOpen(false);
              setIdentityOpen(true);
            }}
          >
            {identity ? "Change identity" : "Set identity"}
          </RailMenuItem>
          {/* Amend is a mode, not a one-shot: the button below reads "Amend commit"
              while it is on, and the list says so when it is. */}
        </div>
      ) : null}

      {/*
        No always-on reason line. The metas row above already shows the length
        and the identity; anything else is said when the user tries to commit
        (`commitBlockedNotice`). The identity form stays reachable from `⋯`.
      */}

      <Button
        size="sm"
        variant="primary"
        // `busy` is the only real disablement: a logical blocker must stay
        // clickable so the click can explain itself (`aria-disabled` announces
        // the same thing to assistive technology without swallowing the press).
        disabled={busy}
        aria-disabled={!readiness.canCommit || count.over}
        title={readiness.reason ?? label}
        onClick={() => void submit()}
        aria-label={label}
      >
        {busy ? "Committing…" : label}
      </Button>

      {identityOpen ? (
        <form
          className="mt-1 flex flex-col gap-1.5 rounded-sm border border-line bg-raised/60 p-2"
          data-testid="identity-form"
          onSubmit={(event) => {
            event.preventDefault();
            void saveIdentity();
          }}
        >
          <p className="text-[11px] text-ink-muted">
            These are written to <span className="font-mono">.git/config</span>, for this repository
            only — never to your global git config.
          </p>
          <input
            aria-label="Commit name"
            placeholder="Name"
            value={name}
            onChange={(event) => setName(event.target.value)}
            className="rounded-sm border border-line bg-sunken px-2 py-1 text-xs text-ink outline-none focus:border-accent"
          />
          <input
            aria-label="Commit email"
            placeholder="Email"
            type="email"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            className="rounded-sm border border-line bg-sunken px-2 py-1 text-xs text-ink outline-none focus:border-accent"
          />
          <label className="flex items-start gap-1.5 text-[11px] text-ink-muted">
            <input
              type="checkbox"
              aria-label="Write identity to this repository"
              checked={consent}
              onChange={(event) => setConsent(event.target.checked)}
              className="mt-0.5"
            />
            Write these to this repository&apos;s config
          </label>
          <div className="flex items-center justify-end gap-2">
            <Button size="sm" variant="ghost" type="button" onClick={() => setIdentityOpen(false)}>
              Cancel
            </Button>
            <Button
              size="sm"
              variant="secondary"
              type="submit"
              disabled={
                !consent || name.trim().length === 0 || email.trim().length === 0 || busy || blocked
              }
            >
              Save identity
            </Button>
          </div>
          <p className="text-[11px] text-ink-faint">
            Or run <span className="font-mono">git config --global user.name &quot;…&quot;</span> in
            a terminal to set it for every repository.
          </p>
        </form>
      ) : null}

      {replaceOpen ? (
        <ConfirmDialog
          open
          tone="accent"
          title="Replace the current commit message?"
          description="The generated message replaces the draft you have typed; the draft is not kept."
          confirmLabel="Replace draft"
          onConfirm={() => {
            setReplaceOpen(false);
            void runGeneration();
          }}
          onCancel={() => setReplaceOpen(false)}
        />
      ) : null}
    </div>
  );
}
