# Build plan: task sizes and managing the tracker from the UI (spec 01)

- Status: approved (owner request and answers, 2026-11-29)
- Created: 2026-11-29
- Builds: 01 "Tasks" (size) and "Managing the tracker from the UI". Out of scope: deleting tickets and epics, size totals, Jira sync.

## Owner answers (2026-11-29)

- The UI creates tickets and epics as well as linking them (title, optional Jira key and URL; title and Jira link editable).
- Ticket and epic pages are reached from a "Tickets & epics" section in the Inbox rail, and from parent chips.
- Sizes are relative effort (one-line guide per size in the skill), not time.
- Size is shown on each task row only; no roll-ups.

## Slices

Sizes use the scale they introduce.

| Slice | Size | What | Done when |
| --- | --- | --- | --- |
| TM1 | S | **Task size.** Migration 0018 `task.size`; core `TASK_SIZES`, create and update take `size`; CLI `task add --size`, `task size <key> <size\|none>`, size in `task list`/`show`; `PATCH /api/topics/:slug/tasks/:key` (`size`). | Core, CLI and server tests. |
| TM2 | M | **Tickets and epics API.** Core `updateTicket`/`updateEpic` (title, Jira key and URL). Server: `GET /api/tickets/:slug`, `GET /api/epics/:slug` (item, parents or children, topics as list items), `POST /api/tickets` and `/api/epics`, `PATCH` them, `POST …/status`, `PUT`/`DELETE /api/topics/:slug/parents/:kind/:parent`, `PUT`/`DELETE /api/tickets/:slug/epics/:epic`. | Server tests. |
| TM3 | S | **Skill.** The axiom skill asks agents to size every task they add, with the guide. | Skill text. |
| TM4 | M | **Topic page.** Size chip (select) on task rows; topic status select in the header; parent editor (chips link to the parent's page, remove, add from a picker with "new ticket"/"new epic"). | Web tests; browser check. |
| TM5 | L | **Ticket and epic pages.** Routes `/ticket/:slug`, `/epic/:slug` in all three layouts; status select (locked with Jira), edit title and Jira link, a ticket's epics editor, an epic's tickets, topics under it. Inbox rail "Tickets & epics" section; Console tree rows open the pages. | Web tests; browser check. |

TM1 and TM2 first, then TM3–TM5.
