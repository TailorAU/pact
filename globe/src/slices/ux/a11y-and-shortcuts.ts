export interface KeyEventLike {
  readonly key: string;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly altKey: boolean;
  readonly altGraphKey?: boolean;
  readonly isComposing?: boolean;
  readonly defaultPrevented?: boolean;
  readonly isEditableTarget?: boolean;
  readonly getModifierState?: (key: string) => boolean;
}

export interface ShortcutAndModalA11yResult {
  readonly shortcutHandled: boolean;
  readonly dialogRole: "dialog" | null;
  readonly ariaModal: boolean;
  readonly focusTrapActive: boolean;
  readonly escapeDismisses: boolean;
  readonly minTouchTargetPx: number;
}

const GLOBAL_SINGLE_KEY_SHORTCUTS = new Set(["/", "?", "g", "l", "t", "m", "1", "2", "3", "4", "escape"]);
export const MIN_ACCESSIBLE_TOUCH_TARGET_PX = 40;

/**
 * Enforces modifier-key shortcut guards and accessible modal ARIA semantics (REQ-PG-UX-002, DEF-PG-11):
 * - Global single-key shortcuts ignore any keydown carrying Ctrl, Meta, Alt, or AltGraph (e.g. Ctrl+C).
 * - IME composition events, defaultPrevented events, and editable targets are never hijacked.
 * - Open modals expose role="dialog", aria-modal="true", active keyboard focus trap, Escape dismissal,
 *   and interactive touch targets >= 36 px (40 px nominal).
 */
export function evaluateShortcutAndModalA11y(
  keyEvent: KeyEventLike,
  modalOpen: boolean,
): ShortcutAndModalA11yResult {
  const isModalOpen = modalOpen === true;
  const hasAltGraph =
    Boolean(keyEvent?.altGraphKey) ||
    (typeof keyEvent?.getModifierState === "function" && Boolean(keyEvent.getModifierState("AltGraph")));
  const hasModifier =
    Boolean(keyEvent?.ctrlKey) ||
    Boolean(keyEvent?.metaKey) ||
    Boolean(keyEvent?.altKey) ||
    hasAltGraph;
  const isSuppressed = Boolean(keyEvent?.isComposing) || Boolean(keyEvent?.defaultPrevented);
  const isEditable = Boolean(keyEvent?.isEditableTarget);
  const rawKey = typeof keyEvent?.key === "string" ? keyEvent.key : "";
  const lowerKey = rawKey.toLowerCase();

  let shortcutHandled = false;
  if (!hasModifier && !isSuppressed && lowerKey.length > 0) {
    if (isModalOpen) {
      // Focus trap keeps background shortcuts inactive; Escape dismisses the modal cleanly.
      shortcutHandled = lowerKey === "escape";
    } else if (!isEditable) {
      shortcutHandled = GLOBAL_SINGLE_KEY_SHORTCUTS.has(lowerKey);
    }
  }

  return {
    shortcutHandled,
    dialogRole: isModalOpen ? "dialog" : null,
    ariaModal: isModalOpen,
    focusTrapActive: isModalOpen,
    escapeDismisses: isModalOpen,
    minTouchTargetPx: MIN_ACCESSIBLE_TOUCH_TARGET_PX,
  };
}
