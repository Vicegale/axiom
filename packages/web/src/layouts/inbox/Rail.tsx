import { Link } from "wouter";
import type { EpicItem, Health, TicketItem, TopicListItem } from "../../api";
import { MAIN_VIEWS, PILES, VIEW_DOT, VIEW_LABEL, type ViewId } from "../../lib/domain";
import { healthRows } from "../../lib/health";
import { inView } from "../../lib/topics";
import { hrefs } from "../shared/routes";

/** The rail entry for the current route; a ticket or epic page is `ticket:<slug>` / `epic:<slug>`. */
export type Active =
  | "all"
  | ViewId
  | "notifications"
  | "settings"
  | `ticket:${string}`
  | `epic:${string}`
  | null;

interface NavProps {
  href: string;
  label: string;
  count?: number;
  dot?: string;
  /** A glyph in place of the status dot (◆ epic, ▪ ticket). */
  glyph?: string;
  active: boolean;
  attn?: boolean;
  extra?: string;
}

function Nav({ href, label, count, dot, glyph, active, attn, extra }: NavProps) {
  return (
    <Link
      href={href}
      className={`nav${attn ? " has-attn" : ""}${extra ? ` ${extra}` : ""}`}
      aria-current={active ? "page" : undefined}
    >
      {dot ? <i className={`sdot ${dot}`} aria-hidden="true" /> : null}
      {glyph ? (
        <span className="nav-glyph" aria-hidden="true">
          {glyph}
        </span>
      ) : null}
      <span className="lbl">{label}</span>
      {count !== undefined ? <span className="n">{count}</span> : null}
    </Link>
  );
}

interface Props {
  topics: readonly TopicListItem[];
  /** Undefined while they load. */
  epics?: readonly EpicItem[];
  tickets?: readonly TicketItem[];
  notificationCount: number;
  health: Health | undefined;
  active: Active;
  now: Date;
  collapsed: boolean;
  /** The resize handle; it lives inside the landmark it resizes. */
  splitter?: React.ReactNode;
}

export function Rail({
  topics,
  epics,
  tickets,
  notificationCount,
  health,
  active,
  now,
  collapsed,
  splitter,
}: Props) {
  const count = (v: ViewId) => topics.filter((t) => inView(t, v)).length;
  return (
    <nav className="rail" id="rail" aria-label="Mailboxes" hidden={collapsed}>
      <div className="rail-scroll">
        <Nav
          href={hrefs.all}
          label={VIEW_LABEL.all}
          count={topics.length}
          active={active === "all"}
        />
        <h2 className="rail-h">Views</h2>
        {MAIN_VIEWS.map((v) => (
          <Nav
            key={v}
            href={hrefs.view(v)}
            label={VIEW_LABEL[v]}
            count={count(v)}
            dot={VIEW_DOT[v]}
            active={active === v}
            attn={v === "attention" && count(v) > 0}
          />
        ))}
        <h2 className="rail-h">Piles</h2>
        {PILES.map((v) => (
          <Nav
            key={v}
            href={hrefs.view(v)}
            label={VIEW_LABEL[v]}
            count={count(v)}
            dot={VIEW_DOT[v]}
            active={active === v}
          />
        ))}
        <WorkItems epics={epics} tickets={tickets} active={active} />
        <Nav
          href={hrefs.notifications}
          label="Notifications"
          count={notificationCount}
          active={active === "notifications"}
          extra="nav-notifs"
        />
        <Nav href={hrefs.settings} label="Settings" active={active === "settings"} />
        <div className="health-block">
          <h2 className="rail-h" style={{ marginTop: 0 }}>
            Health
          </h2>
          <ul className="health">
            {healthRows(health, now).map((r) => (
              <li key={r.name} data-state={r.state}>
                <i className="hd" aria-hidden="true" />
                <b>{r.name}</b>
                <p>{r.text}</p>
              </li>
            ))}
          </ul>
        </div>
      </div>
      {splitter}
    </nav>
  );
}

/**
 * "Tickets & epics": each epic with its tickets under it, then the tickets with no epic. A
 * ticket under two epics shows under both.
 */
function WorkItems({
  epics,
  tickets,
  active,
}: {
  epics: readonly EpicItem[] | undefined;
  tickets: readonly TicketItem[] | undefined;
  active: Active;
}) {
  if (!epics || !tickets) return null;
  const ticketNav = (t: TicketItem, key: string, sub: boolean) => (
    <Nav
      key={key}
      href={hrefs.ticket(t.slug)}
      label={t.title}
      count={t.topicCount}
      glyph="▪"
      active={active === `ticket:${t.slug}`}
      extra={sub ? "nav-sub" : undefined}
    />
  );
  return (
    <>
      <h2 className="rail-h">Tickets &amp; epics</h2>
      {epics.length === 0 && tickets.length === 0 ? (
        <p className="rail-empty">None yet. Add one from a topic&apos;s Parents.</p>
      ) : null}
      {epics.map((e) => (
        <div key={`epic:${e.slug}`} className="nav-group">
          <Nav
            href={hrefs.epic(e.slug)}
            label={e.title}
            count={e.topicCount}
            glyph="◆"
            active={active === `epic:${e.slug}`}
          />
          {tickets
            .filter((t) => t.epics.some((x) => x.slug === e.slug))
            .map((t) => ticketNav(t, `${e.slug}/${t.slug}`, true))}
        </div>
      ))}
      {tickets.filter((t) => t.epics.length === 0).map((t) => ticketNav(t, t.slug, false))}
    </>
  );
}
