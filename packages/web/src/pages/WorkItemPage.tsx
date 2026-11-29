import { useState } from "react";
import { Link } from "wouter";
import {
  ApiError,
  api,
  type EpicPage,
  type ParentKind,
  type TicketPage,
  type TopicListItem,
} from "../api";
import { StatusPill } from "../components/StatusPill";
import { WorkItemStatusControl } from "../components/StatusSelect";
import { TaskBadge } from "../components/Tasks";
import { Parents } from "../components/TopicDetail";
import { TopicPicker } from "../components/WorkItemPicker";
import { useAxiom } from "../data/DataProvider";
import { useActions } from "../data/useActions";
import { useResource } from "../data/useResource";
import { hrefs } from "../layouts/shared/routes";
import { ago } from "../lib/time";
import { useNow } from "../lib/useNow";
import "../styles/workitem.css";

const KIND_LABEL: Record<ParentKind, string> = { ticket: "Ticket", epic: "Epic" };

/**
 * A ticket's or an epic's page (01, "Managing the tracker from the UI"): its status, Jira link,
 * parents or tickets, and the topics under it. Every layout renders it full width.
 */
export function WorkItemPage({ kind, slug }: { kind: ParentKind; slug: string }) {
  const { tick } = useAxiom();
  const { data, error } = useResource<TicketPage | EpicPage>(
    `${kind}:${slug}`,
    () => (kind === "ticket" ? api.ticket(slug) : api.epic(slug)),
    tick,
  );
  if (error && !data) {
    return (
      <div className="page-inner wi-page">
        <p className="empty" role="alert">
          {error instanceof ApiError && error.status === 404
            ? `No ${kind} called "${slug}".`
            : `Could not load the ${kind}: ${error.message}`}
        </p>
      </div>
    );
  }
  if (!data) {
    return (
      <div className="page-inner wi-page">
        <p className="empty">Loading.</p>
      </div>
    );
  }
  return kind === "ticket" ? (
    <TicketView item={data as TicketPage} />
  ) : (
    <EpicView item={data as EpicPage} />
  );
}

function TicketView({ item }: { item: TicketPage }) {
  const actions = useActions();
  const { epics } = useAxiomLists();
  const parents = item.epics.map((e) => {
    const full = epics?.find((x) => x.slug === e.slug);
    return {
      kind: "epic" as const,
      slug: e.slug,
      title: e.title,
      status: full?.status ?? "to do",
      jiraKey: full?.jiraKey ?? null,
      jiraStatus: full?.jiraStatus ?? null,
      locked: full?.locked ?? false,
    };
  });
  return (
    <div className="page-inner wi-page">
      <Header kind="ticket" item={item} />
      <dl className="facts">
        <dt>Epics</dt>
        <dd>
          <Parents
            parents={parents}
            ticketEpics={{}}
            kinds={["epic"]}
            onAdd={(_kind, epic) => api.addTicketEpic(item.slug, epic)}
            onRemove={(_kind, epic) => void actions.removeTicketEpic(item.slug, epic)}
          />
        </dd>
        <JiraFacts item={item} />
      </dl>
      <TopicsSection
        id="h-topics"
        heading="Topics"
        topics={item.topics}
        kind="ticket"
        parent={item.slug}
        canAdd
      />
    </div>
  );
}

function EpicView({ item }: { item: EpicPage }) {
  const ticketTopics = item.tickets.reduce((n, t) => n + t.topics.length, 0);
  return (
    <div className="page-inner wi-page">
      <Header kind="epic" item={item} />
      <dl className="facts">
        <dt>Under it</dt>
        <dd>
          {item.ticketCount} {item.ticketCount === 1 ? "ticket" : "tickets"}, {item.topicCount}{" "}
          {item.topicCount === 1 ? "topic" : "topics"}
          {ticketTopics ? <span className="meta"> ({ticketTopics} through tickets)</span> : null}
        </dd>
        <JiraFacts item={item} />
      </dl>

      <section className="sec" aria-labelledby="h-tickets">
        <div className="sec-h">
          <div className="sec-title">
            <h2 id="h-tickets">Tickets</h2>
            <span className="count">{item.tickets.length}</span>
          </div>
        </div>
        {item.tickets.length ? (
          <ul className="wi-tickets">
            {item.tickets.map((t) => (
              <li key={t.slug} className="wi-ticket">
                <div className="wi-ticket-h">
                  <Link href={hrefs.ticket(t.slug)} className="wi-ticket-t">
                    <span className="chip-kind">Ticket</span> {t.title}
                  </Link>
                  <span className="meta wi-ticket-st">
                    {t.jiraKey ? `${t.jiraKey} ${t.jiraStatus ?? ""}` : t.status}
                  </span>
                  <span className="count">
                    {t.topics.length} {t.topics.length === 1 ? "topic" : "topics"}
                  </span>
                </div>
                {t.topics.length ? <TopicRows topics={t.topics} /> : null}
              </li>
            ))}
          </ul>
        ) : (
          <p className="empty-line">
            No tickets. Add this epic to a ticket from the ticket&apos;s page.
          </p>
        )}
      </section>

      <TopicsSection
        id="h-direct"
        heading="Topics directly under this epic"
        topics={item.topics}
        kind="epic"
        parent={item.slug}
        canAdd
      />
    </div>
  );
}

/** The tickets and epics the pickers need for chip details; fetched once per change. */
function useAxiomLists() {
  const { tick } = useAxiom();
  const { data } = useResource("epics", api.epics, tick);
  return { epics: data };
}

function Header({ kind, item }: { kind: ParentKind; item: TicketPage | EpicPage }) {
  const actions = useActions();
  const [editing, setEditing] = useState(false);
  return (
    <>
      <div className="r-top">
        <span className="slug">
          <span className="chip-kind">{KIND_LABEL[kind]}</span> {item.slug}
        </span>
        {editing ? null : (
          <button type="button" className="btn sm" onClick={() => setEditing(true)}>
            Edit
          </button>
        )}
      </div>
      {editing ? (
        <EditForm kind={kind} item={item} onDone={() => setEditing(false)} />
      ) : (
        <h1 className="r-h1" id="main-title" tabIndex={-1}>
          {item.title}
        </h1>
      )}
      <div className="status-row">
        <WorkItemStatusControl
          item={item}
          label={`${KIND_LABEL[kind]} status`}
          onChange={(status) => void actions.setWorkItemStatus(kind, item.slug, status)}
        />
        {item.locked ? (
          <span className="status-note">Status from Jira. Unlink it to set the status here.</span>
        ) : null}
      </div>
    </>
  );
}

function JiraFacts({ item }: { item: TicketPage | EpicPage }) {
  return (
    <>
      <dt>Jira</dt>
      <dd>
        {item.jiraKey ? (
          item.jiraUrl ? (
            <a href={item.jiraUrl} target="_blank" rel="noreferrer" className="wi-jira">
              {item.jiraKey}
            </a>
          ) : (
            <span className="wi-jira">{item.jiraKey}</span>
          )
        ) : (
          <span className="meta">Not linked</span>
        )}
      </dd>
    </>
  );
}

function EditForm({
  kind,
  item,
  onDone,
}: {
  kind: ParentKind;
  item: TicketPage | EpicPage;
  onDone: () => void;
}) {
  const { refresh } = useAxiom();
  const [title, setTitle] = useState(item.title);
  const [jiraKey, setJiraKey] = useState(item.jiraKey ?? "");
  const [jiraUrl, setJiraUrl] = useState(item.jiraUrl ?? "");
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const jiraHalf = (jiraKey.trim() === "") !== (jiraUrl.trim() === "");
  const ok = title.trim() !== "" && !jiraHalf;
  return (
    <form
      className="wi-edit"
      aria-label={`Edit ${kind}`}
      onSubmit={async (e) => {
        e.preventDefault();
        if (!ok) return;
        setBusy(true);
        setFailure(null);
        try {
          const key = jiraKey.trim();
          const url = jiraUrl.trim();
          const jiraChanged = key !== (item.jiraKey ?? "") || url !== (item.jiraUrl ?? "");
          await api.updateWorkItem(kind, item.slug, {
            title: title.trim(),
            ...(jiraChanged ? { jira: key ? { key, url } : null } : {}),
          });
          onDone();
        } catch (err) {
          setFailure(err instanceof Error ? err.message : String(err));
        } finally {
          setBusy(false);
          refresh();
        }
      }}
    >
      <label>
        <span>Title</span>
        <input
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          required
          // biome-ignore lint/a11y/noAutofocus: the owner asked to edit
          autoFocus
        />
      </label>
      <label>
        <span>Jira key</span>
        <input
          className="mono"
          value={jiraKey}
          onChange={(e) => setJiraKey(e.target.value)}
          placeholder="Not linked"
        />
      </label>
      <label>
        <span>Jira URL</span>
        <input
          type="url"
          value={jiraUrl}
          onChange={(e) => setJiraUrl(e.target.value)}
          placeholder="Needed with a key"
        />
      </label>
      <p className="wi-form-note">
        {jiraHalf
          ? "Give both a Jira key and its URL, or clear both to unlink."
          : "Clearing the Jira key unlinks it, so the status can be set here."}
      </p>
      {failure ? (
        <p className="picker-error" role="alert">
          {failure}
        </p>
      ) : null}
      <div className="wi-form-actions">
        <button type="button" className="btn ghost sm" onClick={onDone}>
          Cancel
        </button>
        <button type="submit" className="btn primary sm" disabled={!ok || busy}>
          Save
        </button>
      </div>
    </form>
  );
}

function TopicsSection({
  id,
  heading,
  topics,
  kind,
  parent,
  canAdd,
}: {
  id: string;
  heading: string;
  topics: readonly TopicListItem[];
  kind: ParentKind;
  parent: string;
  canAdd?: boolean;
}) {
  const data = useAxiom();
  const actions = useActions();
  return (
    <section className="sec" aria-labelledby={id}>
      <div className="sec-h">
        <div className="sec-title">
          <h2 id={id}>{heading}</h2>
          <span className="count">{topics.length}</span>
        </div>
        {canAdd ? (
          <TopicPicker
            topics={data.topics ?? []}
            exclude={topics.map((t) => t.slug)}
            label="Add topic"
            onPick={(slug) => api.addParent(slug, kind, parent)}
          />
        ) : null}
      </div>
      {topics.length ? (
        <TopicRows
          topics={topics}
          onRemove={(slug) => void actions.removeParent(slug, kind, parent)}
          removeLabel={`Remove from this ${kind}`}
        />
      ) : (
        <p className="empty-line">No topics yet.</p>
      )}
    </section>
  );
}

/** Topics as compact rows: status, title (opens the topic), status note, tasks, last worked. */
function TopicRows({
  topics,
  onRemove,
  removeLabel,
}: {
  topics: readonly TopicListItem[];
  onRemove?: (slug: string) => void;
  removeLabel?: string;
}) {
  const now = useNow();
  return (
    <ul className="wi-topics">
      {topics.map((t) => (
        <li key={t.slug} className={`wi-topic${t.views.includes("closed") ? " is-closed" : ""}`}>
          <span className="wi-topic-st">
            <StatusPill status={t.status} />
          </span>
          <div className="wi-topic-main">
            <Link href={hrefs.topic(t.slug)} className="wi-topic-t">
              {t.title}
            </Link>
            {t.statusNote ? <span className="wi-topic-note">{t.statusNote}</span> : null}
          </div>
          <TaskBadge counts={t.taskCounts} />
          <span className="meta wi-topic-ago" title={t.lastWorkedAt}>
            {ago(t.lastWorkedAt, now)}
          </span>
          {onRemove ? (
            <button
              type="button"
              className="chip-x"
              aria-label={`Remove ${t.title}`}
              title={removeLabel}
              onClick={() => onRemove(t.slug)}
            >
              ×
            </button>
          ) : null}
        </li>
      ))}
    </ul>
  );
}
