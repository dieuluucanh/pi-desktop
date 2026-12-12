import type { ComposerOperationDerived } from "../../../shared/composer-operation";
import { WORKFLOW_OWNER_ID } from "../../../shared/workflow-bundle";
import { cn } from "../ui/cn";

/**
 * The one-line refinement status above the composer.
 *
 * Terminal parity: a live refinement is a single muted line, with no model,
 * stage text, border, spinner box or Cancel button. Esc (or Stop) owns
 * cancellation. A future non-Workflow transform publisher gets a neutral
 * generic label without narrowing the shared composer-operation contract.
 */
export interface ComposerRefinementStatusProps {
  operation: ComposerOperationDerived;
  className?: string;
}

export function ComposerRefinementStatus({ operation, className }: ComposerRefinementStatusProps) {
  if (!operation.isRunning && !operation.isAwaitingInput) return null;
  const workflow = operation.runningControl?.ownerId === WORKFLOW_OWNER_ID;
  return (
    <p
      data-testid="composer-refinement-status"
      data-owner={workflow ? "workflow" : "generic"}
      role="status"
      aria-live="polite"
      className={cn("min-w-0 break-words px-1 text-[11px] text-ink-muted", className)}
    >
      {workflow ? "Refining prompt…" : "Working…"}
    </p>
  );
}
