import { useEffect, useId, useState } from "react";
import { api, type ParentKind, type TopicListItem } from "../api";
import { useAxiom } from "../data/DataProvider";
import { Modal } from "./Modal";
import { StatusPill } from "./StatusPill";
import "../styles/picker.css";

const KIND_LABEL: Record<ParentKind, string> = { ticket: "Ticket", epic: "Epic" };

/** A slug from a title: lowercase kebab-case, as the server requires. */
export function slugify(title: string): string {
  return title
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60)
    .replace(/-+$/, "");
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

interface Candidate {
  kind: ParentKind;
  slug: string;
  title: string;
  jiraKey: string | null;
  status: string;
  jiraStatus: string | null;
}

interface PickerProps {
  /** Which kinds can be picked (a topic: both; a ticket's parents: epics only). */
  kinds: readonly ParentKind[];
  /** `kind:slug` of the parents it already has, left out of the list. */
  exclude: readonly string[];
  /** The button's text and the dialog's name. */
  label: string;
  /** Links the picked (or just created) ticket or epic. Throws to show an error in the picker. */
  onPick: (kind: ParentKind, slug: string) => Promise<unknown>;
}

/**
 * "Add parent": pick an existing ticket or epic, or create one and link it in one go (01,
 * "Managing the tracker from the UI"). Errors stay in the dialog; the page refreshes after.
 */
export function WorkItemPicker({ kinds, exclude, label, onPick }: PickerProps) {
  const { refresh } = useAxiom();
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<Candidate[] | null>(null);
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [creating, setCreating] = useState<ParentKind | null>(null);
  const id = useId();

  useEffect(() => {
    if (!open) return;
    let live = true;
    setItems(null);
    setFailure(null);
    setCreating(null);
    setQuery("");
    Promise.all([
      kinds.includes("epic") ? api.epics() : Promise.resolve([]),
      kinds.includes("ticket") ? api.tickets() : Promise.resolve([]),
    ])
      .then(([epics, tickets]) => {
        if (!live) return;
        setItems([
          ...epics.map((e) => ({ ...e, kind: "epic" as const })),
          ...tickets.map((t) => ({ ...t, kind: "ticket" as const })),
        ]);
      })
      .catch((e: unknown) => live && setFailure(message(e)));
    return () => {
      live = false;
    };
  }, [open, kinds]);

  async function act(fn: () => Promise<unknown>) {
    setBusy(true);
    setFailure(null);
    try {
      await fn();
      setOpen(false);
    } catch (e) {
      setFailure(message(e));
    } finally {
      setBusy(false);
      refresh();
    }
  }

  const q = query.trim().toLowerCase();
  const shown = (items ?? [])
    .filter((c) => !exclude.includes(`${c.kind}:${c.slug}`))
    .filter(
      (c) =>
        !q ||
        c.title.toLowerCase().includes(q) ||
        c.slug.includes(q) ||
        (c.jiraKey ?? "").toLowerCase().includes(q),
    );

  return (
    <div className="picker-wrap wi-picker-wrap">
      <button
        type="button"
        className="btn sm"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={() => setOpen((o) => !o)}
      >
        {label}
      </button>
      {open ? (
        <Modal className="picker" label={label} onClose={() => setOpen(false)}>
          <div id={id} className="picker-body">
            <div className="picker-top">
              <p className="picker-h">{creating ? `New ${creating}` : label}</p>
              <button type="button" className="btn ghost sm" onClick={() => setOpen(false)}>
                Close
              </button>
            </div>
            {failure ? (
              <p className="picker-error" role="alert">
                {failure}
              </p>
            ) : null}
            {creating ? (
              <NewWorkItemForm
                kind={creating}
                busy={busy}
                initialTitle={query}
                onCancel={() => setCreating(null)}
                onCreate={(body) =>
                  act(async () => {
                    await api.createWorkItem(creating, body);
                    await onPick(creating, body.slug);
                  })
                }
              />
            ) : (
              <>
                <input
                  className="picker-search"
                  type="search"
                  placeholder={`Search ${kinds.map((k) => `${k}s`).join(" and ")}`}
                  aria-label={`Search ${kinds.map((k) => `${k}s`).join(" and ")}`}
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                />
                {items === null && !failure ? <p className="picker-empty">Loading.</p> : null}
                {items !== null && shown.length === 0 ? (
                  <p className="picker-empty">
                    {q ? "Nothing matches." : "Nothing left to add. Create one below."}
                  </p>
                ) : null}
                {shown.length ? (
                  <ul>
                    {shown.map((c) => (
                      <li key={`${c.kind}:${c.slug}`}>
                        <div>
                          <span className="picker-t">
                            <span className="chip-kind">{KIND_LABEL[c.kind]}</span> {c.title}
                          </span>
                          <span className="picker-sub">
                            <span>{c.slug}</span>
                            <span>
                              {c.jiraKey ? `${c.jiraKey} ${c.jiraStatus ?? ""}` : c.status}
                            </span>
                          </span>
                        </div>
                        <button
                          type="button"
                          className="btn sm"
                          disabled={busy}
                          aria-label={`Add ${c.kind} ${c.title}`}
                          onClick={() => void act(() => onPick(c.kind, c.slug))}
                        >
                          Add
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : null}
                <div className="wi-new">
                  {kinds.map((k) => (
                    <button
                      key={k}
                      type="button"
                      className="btn ghost sm"
                      onClick={() => {
                        setFailure(null);
                        setCreating(k);
                      }}
                    >
                      + New {k}
                    </button>
                  ))}
                </div>
              </>
            )}
          </div>
        </Modal>
      ) : null}
    </div>
  );
}

function NewWorkItemForm({
  kind,
  busy,
  initialTitle,
  onCancel,
  onCreate,
}: {
  kind: ParentKind;
  busy: boolean;
  initialTitle: string;
  onCancel: () => void;
  onCreate: (body: { slug: string; title: string; jira?: { key: string; url: string } }) => void;
}) {
  const [title, setTitle] = useState(initialTitle.trim());
  const [slug, setSlug] = useState<string | null>(null);
  const [jiraKey, setJiraKey] = useState("");
  const [jiraUrl, setJiraUrl] = useState("");
  const id = useId();
  const effectiveSlug = slug ?? slugify(title);
  const jiraHalf = (jiraKey.trim() === "") !== (jiraUrl.trim() === "");
  const ok = title.trim() !== "" && effectiveSlug !== "" && !jiraHalf;
  return (
    <form
      className="wi-form"
      onSubmit={(e) => {
        e.preventDefault();
        if (!ok) return;
        onCreate({
          slug: effectiveSlug,
          title: title.trim(),
          ...(jiraKey.trim() ? { jira: { key: jiraKey.trim(), url: jiraUrl.trim() } } : {}),
        });
      }}
    >
      <label htmlFor={`${id}-t`}>Title</label>
      <input
        id={`${id}-t`}
        value={title}
        onChange={(e) => setTitle(e.target.value)}
        placeholder={kind === "ticket" ? "e.g. Login flow" : "e.g. Platform"}
        required
        // biome-ignore lint/a11y/noAutofocus: the dialog opened to type this
        autoFocus
      />
      <label htmlFor={`${id}-s`}>Slug</label>
      <input
        id={`${id}-s`}
        className="mono"
        value={effectiveSlug}
        onChange={(e) => setSlug(e.target.value)}
        placeholder="From the title"
        pattern="[a-z0-9]+(-[a-z0-9]+)*"
        title="Lowercase kebab-case: a-z, 0-9, single dashes"
        required
      />
      <label htmlFor={`${id}-k`}>Jira key</label>
      <input
        id={`${id}-k`}
        className="mono"
        value={jiraKey}
        onChange={(e) => setJiraKey(e.target.value)}
        placeholder="Optional, e.g. AX-12"
      />
      <label htmlFor={`${id}-u`}>Jira URL</label>
      <input
        id={`${id}-u`}
        value={jiraUrl}
        onChange={(e) => setJiraUrl(e.target.value)}
        placeholder="Needed with a key"
        type="url"
      />
      <p className="wi-form-note">
        {jiraHalf
          ? "Give both a Jira key and its URL, or neither."
          : "With a Jira key, the status comes from Jira and is locked here."}
      </p>
      <div className="wi-form-actions">
        <button type="button" className="btn ghost sm" onClick={onCancel}>
          Back
        </button>
        <button type="submit" className="btn primary sm" disabled={!ok || busy}>
          Create and add {kind}
        </button>
      </div>
    </form>
  );
}

/**
 * "Add topic" on a ticket or epic page: pick one of the open topics not already under it.
 */
export function TopicPicker({
  topics,
  exclude,
  label,
  onPick,
}: {
  topics: readonly TopicListItem[];
  exclude: readonly string[];
  label: string;
  onPick: (slug: string) => Promise<unknown>;
}) {
  const { refresh } = useAxiom();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const id = useId();
  const q = query.trim().toLowerCase();
  const shown = topics
    .filter((t) => !exclude.includes(t.slug))
    .filter((t) => !q || t.title.toLowerCase().includes(q) || t.slug.includes(q));

  async function pick(slug: string) {
    setBusy(true);
    setFailure(null);
    try {
      await onPick(slug);
      setOpen(false);
    } catch (e) {
      setFailure(message(e));
    } finally {
      setBusy(false);
      refresh();
    }
  }

  return (
    <div className="picker-wrap">
      <button
        type="button"
        className="btn sm"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={() => {
          setQuery("");
          setFailure(null);
          setOpen((o) => !o);
        }}
      >
        {label}
      </button>
      {open ? (
        <Modal className="picker" label={label} onClose={() => setOpen(false)}>
          <div id={id} className="picker-body">
            <div className="picker-top">
              <p className="picker-h">{label}</p>
              <button type="button" className="btn ghost sm" onClick={() => setOpen(false)}>
                Close
              </button>
            </div>
            <input
              className="picker-search"
              type="search"
              placeholder="Search topics"
              aria-label="Search topics"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            {failure ? (
              <p className="picker-error" role="alert">
                {failure}
              </p>
            ) : null}
            {shown.length === 0 ? (
              <p className="picker-empty">{q ? "No topics match." : "No other open topics."}</p>
            ) : (
              <ul>
                {shown.map((t) => (
                  <li key={t.slug}>
                    <div>
                      <span className="picker-t">{t.title}</span>
                      <span className="picker-sub">
                        <span>{t.slug}</span>
                        <StatusPill status={t.status} />
                      </span>
                    </div>
                    <button
                      type="button"
                      className="btn sm"
                      disabled={busy}
                      aria-label={`Add topic ${t.title}`}
                      onClick={() => void pick(t.slug)}
                    >
                      Add
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </Modal>
      ) : null}
    </div>
  );
}
