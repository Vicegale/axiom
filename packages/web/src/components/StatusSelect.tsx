import {
  TOPIC_STATUSES,
  type TopicStatus,
  WORK_ITEM_STATUS_CLASS,
  WORK_ITEM_STATUSES,
  type WorkItemStatus,
} from "../lib/domain";
import { Lock } from "./Icons";

/**
 * A topic's status as a pill the owner can change (01, "Managing the tracker from the UI"). A
 * null status (several threads) shows a dash until one is picked.
 */
export function TopicStatusSelect({
  status,
  label,
  onChange,
}: {
  status: TopicStatus | null;
  label: string;
  onChange: (status: TopicStatus) => void;
}) {
  return (
    <label
      className={`pill pill-select ${status ? `s-${status}` : "none"}`}
      title="Set the status by hand. The next thread event works it out again."
    >
      <select
        value={status ?? ""}
        onChange={(e) => onChange(e.target.value as TopicStatus)}
        aria-label={label}
      >
        {status === null ? (
          <option value="" disabled>
            —
          </option>
        ) : null}
        {TOPIC_STATUSES.map((s) => (
          <option key={s} value={s}>
            {s}
          </option>
        ))}
      </select>
    </label>
  );
}

/**
 * A ticket's or epic's status: a select when Axiom owns it, Jira's status (locked) otherwise.
 */
export function WorkItemStatusControl({
  item,
  label,
  onChange,
}: {
  item: { status: string; jiraKey: string | null; jiraStatus: string | null; locked: boolean };
  label: string;
  onChange: (status: WorkItemStatus) => void;
}) {
  if (item.locked) {
    return (
      <span className="pill s-idle wi-locked" title="Jira owns this status; Axiom only reads it">
        {item.jiraKey} {item.jiraStatus ?? "not synced"}
        <Lock />
      </span>
    );
  }
  return (
    <label className={`pill pill-select ${WORK_ITEM_STATUS_CLASS[item.status] ?? "s-idle"}`}>
      <select
        value={item.status}
        onChange={(e) => onChange(e.target.value as WorkItemStatus)}
        aria-label={label}
      >
        {WORK_ITEM_STATUSES.map((s) => (
          <option key={s} value={s}>
            {s}
          </option>
        ))}
      </select>
    </label>
  );
}
