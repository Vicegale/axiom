import { useId } from "react";
import { Modal } from "../components/Modal";

export const SHORTCUTS: readonly (readonly [string, string])[] = [
  ["j", "Next file"],
  ["k", "Previous file"],
  ["]", "Next change in this file"],
  ["v", "Mark viewed and open the next unviewed file; again to unmark"],
  ["s", "Switch split and unified"],
  [
    "Tab",
    "Move into the diff: the chat-bubble button of a line (then ↑ ↓ Home End move between lines)",
  ],
  [
    "Enter",
    "On a line's chat-bubble button: ask about that line; Shift+Enter extends the selection",
  ],
  ["[", "Show or hide the file list"],
  ["?", "Show or hide this list"],
  ["Esc", "Close this list"],
];

/** The keyboard shortcuts, as a native modal dialog (Esc closes it, focus returns to the `?` button). */
export function ShortcutsDialog({ onClose }: { onClose: () => void }) {
  const h = useId();
  return (
    <Modal className="picker rv-keys" labelledBy={h} onClose={onClose}>
      <div className="picker-top">
        <h2 className="picker-h" id={h}>
          Keyboard shortcuts
        </h2>
        <button type="button" className="btn sm ghost" onClick={onClose}>
          Close
        </button>
      </div>
      <dl className="rv-keys-list">
        {SHORTCUTS.map(([key, what]) => (
          <div key={key}>
            <dt>
              <kbd>{key}</kbd>
            </dt>
            <dd>{what}</dd>
          </div>
        ))}
      </dl>
    </Modal>
  );
}
