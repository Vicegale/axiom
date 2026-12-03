import { useId, useRef } from "react";
import { type GroupBy, listArranged, type TypeOrder, type ViewSettings } from "../lib/viewSettings";

const TYPE_ORDERS: readonly { value: TypeOrder; label: string }[] = [
  { value: "path", label: "By path" },
  { value: "top", label: "Folder by folder, top level first" },
  { value: "bottom", label: "Folder by folder, bottom level first" },
];

/**
 * The Arrange button and its menu: Group files, Inside each type, Hide viewed files (B6.2).
 * "By reading plan" is the seam R6 fills in; it stays disabled until a plan exists.
 */
export function ListMenu({
  settings,
  onChange,
  plan,
}: {
  settings: ViewSettings;
  onChange: (patch: Partial<ViewSettings>) => void;
  /** R6: true once a reading plan exists, which enables "By reading plan". */
  plan?: boolean;
}) {
  const id = useId();
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const arranged = listArranged(settings);

  function onToggle(e: { nativeEvent: Event }) {
    const el = menu.current;
    const anchor = button.current;
    if ((e.nativeEvent as Event & { newState?: string }).newState === "open") {
      if (!el || !anchor) return;
      const r = anchor.getBoundingClientRect();
      const width = Math.min(288, window.innerWidth - 16);
      el.style.width = `${width}px`;
      el.style.left = `${Math.max(8, Math.min(r.right - width, window.innerWidth - width - 8))}px`;
      el.style.top = `${r.bottom + 4}px`;
    }
  }

  const groups: { value: GroupBy; label: string; disabled?: boolean; hint?: string }[] = [
    { value: "type", label: "By type" },
    { value: "folder", label: "By folder" },
    {
      value: "plan",
      label: "By reading plan",
      disabled: !plan,
      hint: plan ? undefined : "(none yet)",
    },
  ];

  return (
    <>
      <button
        type="button"
        ref={button}
        className="btn ghost rv-arrange"
        popoverTarget={id}
        aria-pressed={arranged}
        title={arranged ? "Arrange files (changed from the default)" : "Arrange files"}
      >
        <svg
          width="14"
          height="14"
          viewBox="0 0 16 16"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.4"
          strokeLinecap="round"
          aria-hidden="true"
        >
          <path d="M2 3.5h12M5 8h9M8 12.5h6" />
        </svg>
        Arrange
      </button>
      <div
        id={id}
        ref={menu}
        popover="auto"
        className="rv-pop"
        role="dialog"
        aria-label="Arrange files"
        onToggle={onToggle}
      >
        <fieldset>
          <legend>Group files</legend>
          {groups.map((g) => (
            <label key={g.value} className={g.disabled ? "off" : undefined}>
              <input
                type="radio"
                name={`${id}-group`}
                checked={settings.groupBy === g.value}
                disabled={g.disabled}
                onChange={() => onChange({ groupBy: g.value })}
              />
              <span>
                {g.label}
                {g.hint ? <span className="meta"> {g.hint}</span> : null}
              </span>
            </label>
          ))}
        </fieldset>
        {settings.groupBy === "type" ? (
          <fieldset>
            <legend>Inside each type</legend>
            {TYPE_ORDERS.map((o) => (
              <label key={o.value}>
                <input
                  type="radio"
                  name={`${id}-order`}
                  checked={settings.typeOrder === o.value}
                  onChange={() => onChange({ typeOrder: o.value })}
                />
                <span>{o.label}</span>
              </label>
            ))}
          </fieldset>
        ) : null}
        <label className="rv-pop-check">
          <input
            type="checkbox"
            checked={settings.hideViewed}
            onChange={(e) => onChange({ hideViewed: e.target.checked })}
          />
          <span>Hide viewed files</span>
        </label>
      </div>
    </>
  );
}
