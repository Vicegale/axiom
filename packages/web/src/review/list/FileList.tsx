import { useMemo, useState } from "react";
import type { ViewSettings } from "../lib/viewSettings";
import type { PlanView } from "../plan/usePlanView";
import type { ReviewFile } from "../types";
import { ListMenu } from "./ListMenu";
import {
  baseName,
  buildTree,
  type FolderNode,
  filterFiles,
  groupByType,
  isChanged,
  isLock,
  isViewed,
  progress,
  showTypeHeadings,
  type TreeNode,
  tally,
  unviewed,
  type ViewedMap,
} from "./model";
import { groupByPlan, type PlanGroups } from "./plan";

interface Props {
  files: ReviewFile[];
  viewed: ViewedMap;
  selected: string | null;
  settings: ViewSettings;
  onSettings: (patch: Partial<ViewSettings>) => void;
  onSelect: (path: string) => void;
  /** Ticks or unticks the files (the page saves, and rolls back on failure). */
  onToggle: (files: ReviewFile[], viewed: boolean) => void;
  hrefFor: (path: string) => string;
  /** The reading plan: its bar, its topics and the topic picker (R6). */
  plan?: PlanView;
}

const STATUS_CHIP: Partial<Record<ReviewFile["status"], string>> = {
  added: "added",
  deleted: "deleted",
  renamed: "renamed",
  copied: "copied",
};

function Row({
  file,
  viewed,
  selected,
  level,
  showDir,
  onSelect,
  onToggle,
  hrefFor,
}: {
  file: ReviewFile;
  viewed: ViewedMap;
  selected: boolean;
  level: number;
  /** Shows the folder next to the name, for lists where rows of different folders mix. */
  showDir: boolean;
  onSelect: (path: string) => void;
  onToggle: (files: ReviewFile[], viewed: boolean) => void;
  hrefFor: (path: string) => string;
}) {
  const done = isViewed(file, viewed);
  const dir = file.path.includes("/") ? file.path.slice(0, file.path.lastIndexOf("/")) : "";
  const chip = STATUS_CHIP[file.status];
  return (
    <li
      className="rv-row"
      data-selected={selected ? "" : undefined}
      data-viewed={done ? "" : undefined}
      style={{ "--lvl": level } as React.CSSProperties}
    >
      <input
        type="checkbox"
        checked={done}
        aria-label={`Viewed: ${file.path}`}
        onChange={() => onToggle([file], !done)}
      />
      <a
        className="rv-file"
        href={hrefFor(file.path)}
        aria-current={selected ? "true" : undefined}
        title={file.previousPath ? `${file.path}\nrenamed from ${file.previousPath}` : file.path}
        onClick={(e) => {
          if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
          e.preventDefault();
          onSelect(file.path);
        }}
      >
        <span className="rv-nm">{baseName(file.path)}</span>
        {file.uncommitted ? (
          // A dot, not the chip: with a status chip beside it the chip squeezed the name in the 288 px list.
          <span
            className="rv-udot"
            role="img"
            aria-label="uncommitted"
            title="Includes uncommitted edits"
          />
        ) : null}
        {showDir && dir ? <span className="rv-dir">{dir}</span> : null}
        {chip ? <span className={`rv-chip rv-${file.status}`}>{chip}</span> : null}
        {isChanged(file, viewed) ? <span className="rv-chip rv-changed">changed</span> : null}
        <span className="rv-pm">
          <span className="rv-add">+{file.additions}</span>{" "}
          <span className="rv-del">−{file.deletions}</span>
        </span>
      </a>
    </li>
  );
}

function Heading({
  label,
  detail,
  open,
  onToggleOpen,
  tallyText,
  onAll,
  allLabel,
  level,
  tag,
}: {
  label: string;
  detail?: string;
  open: boolean;
  onToggleOpen: () => void;
  tallyText?: string;
  onAll?: () => void;
  allLabel: string;
  level: number;
  tag: "h3" | "div";
}) {
  const Tag = tag;
  return (
    <Tag className="rv-gh" style={{ "--lvl": level } as React.CSSProperties}>
      <button type="button" className="rv-gh-btn" aria-expanded={open} onClick={onToggleOpen}>
        <svg className="rv-caret" width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
          <path d="M3 1.5 7 5 3 8.5" fill="none" stroke="currentColor" strokeWidth="1.5" />
        </svg>
        <span className="rv-gh-label">{label}</span>
        {detail ? <span className="rv-gh-detail">{detail}</span> : null}
        {tallyText ? <span className="count">{tallyText}</span> : null}
      </button>
      {onAll ? (
        <button type="button" className="rv-all" aria-label={allLabel} onClick={onAll}>
          all
        </button>
      ) : null}
    </Tag>
  );
}

/** `‹ [All N topics / 2 of 6 · title] ›`: lists one topic and steps through them (Baton 7.2). */
function TopicPicker({
  groups,
  topic,
  onTopic,
}: {
  groups: PlanGroups;
  topic: number | null;
  onTopic?: (i: number | null) => void;
}) {
  const n = groups.topics.length;
  const go = (i: number | null) => onTopic?.(i);
  return (
    <div className="rv-topics">
      <button
        type="button"
        className="btn ghost sm"
        aria-label="Previous topic"
        disabled={topic === null}
        onClick={() => go(topic === null || topic === 0 ? null : topic - 1)}
      >
        ‹
      </button>
      <select
        aria-label="Topic"
        value={topic === null ? "all" : String(topic)}
        onChange={(e) => go(e.target.value === "all" ? null : Number(e.target.value))}
      >
        <option value="all">All {n} topics</option>
        {groups.topics.map((t) => (
          <option key={t.index} value={t.index}>
            {t.index + 1} of {n} · {t.title}
          </option>
        ))}
      </select>
      <button
        type="button"
        className="btn ghost sm"
        aria-label="Next topic"
        disabled={topic === n - 1}
        onClick={() => go(topic === null ? 0 : topic + 1)}
      >
        ›
      </button>
    </div>
  );
}

/** The left column: progress, filter, Arrange, then the files by type or by folder (B6). */
export function FileList({
  files,
  viewed,
  selected,
  settings,
  onSettings,
  onSelect,
  onToggle,
  hrefFor,
  plan,
}: Props) {
  const [query, setQuery] = useState("");
  /** Headings the owner opened or closed; the rest follow their default (Lock files start closed). */
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const isOpen = (key: string, dflt = true) => open[key] ?? dflt;
  const flip = (key: string, dflt = true) => setOpen((o) => ({ ...o, [key]: !(o[key] ?? dflt) }));

  const prog = useMemo(() => progress(files, viewed), [files, viewed]);
  const filtered = useMemo(() => filterFiles(files, query), [files, query]);
  const headings = useMemo(() => showTypeHeadings(files), [files]);
  const shown = (f: ReviewFile) =>
    !(settings.hideViewed && isViewed(f, viewed) && f.path !== selected);

  const rowProps = { viewed, onSelect, onToggle, hrefFor };
  // The picker counts the topics of the whole PR, whatever the filter hides.
  const allGroups = useMemo(
    () => (plan?.topics ? groupByPlan(files, plan.topics) : null),
    [files, plan?.topics],
  );

  let body: React.ReactNode = null;
  let anyShown = false;

  if (settings.groupBy === "folder") {
    const tree = buildTree(filtered);
    const rows: React.ReactNode[] = [];
    const walk = (nodes: TreeNode[], level: number) => {
      for (const n of nodes) {
        if (n.kind === "file") {
          if (!shown(n.file)) continue;
          rows.push(
            <Row
              key={`f:${n.file.path}`}
              file={n.file}
              selected={n.file.path === selected}
              level={level}
              showDir={false}
              {...rowProps}
            />,
          );
          continue;
        }
        if (!n.files.some(shown)) continue;
        const key = `dir:${n.path}`;
        const t = tally(n.files, viewed);
        const folder: FolderNode = n;
        rows.push(
          <li key={key} className="rv-folder">
            <Heading
              tag="div"
              level={level}
              label={folder.name}
              open={isOpen(key)}
              onToggleOpen={() => flip(key)}
              tallyText={t.total ? `${t.viewed}/${t.total}` : undefined}
              onAll={
                unviewed(folder.files, viewed).length
                  ? () => onToggle(unviewed(folder.files, viewed), true)
                  : undefined
              }
              allLabel={`Mark every file in ${folder.name} viewed`}
            />
          </li>,
        );
        if (isOpen(key)) walk(n.children, level + 1);
      }
    };
    walk(tree, 0);
    anyShown = rows.length > 0;
    body = <ul className="rv-rows">{rows}</ul>;
  } else if (settings.groupBy === "plan" && allGroups) {
    // Topics keep their place in the plan whatever the filter hides.
    const inFilter = new Set(filtered.map((f) => f.path));
    const g: PlanGroups = {
      topics: allGroups.topics,
      extra: allGroups.extra.filter((f) => inFilter.has(f.path)),
      locks: allGroups.locks.filter((f) => inFilter.has(f.path)),
    };
    const vis = (f: ReviewFile) => inFilter.has(f.path) && shown(f);
    const sections: React.ReactNode[] = [];
    const picked = plan?.topic ?? null;
    const rowFor = (f: ReviewFile, level: number) => (
      <Row
        key={f.path}
        file={f}
        selected={f.path === selected}
        level={level}
        showDir
        {...rowProps}
      />
    );
    for (const t of g.topics) {
      if (picked !== null && picked !== t.index) continue;
      const list = t.files.filter(vis);
      if (list.length === 0) continue;
      const key = `plan:${t.index}`;
      const expanded = isOpen(key);
      const own = t.files.filter((f) => inFilter.has(f.path));
      const tl = tally(own, viewed);
      const toTick = unviewed(own, viewed);
      sections.push(
        <section key={key} className="rv-group" aria-label={t.title}>
          <Heading
            tag="h3"
            level={0}
            label={t.title}
            open={expanded}
            onToggleOpen={() => flip(key)}
            tallyText={`${tl.viewed}/${tl.total}`}
            onAll={toTick.length ? () => onToggle(toTick, true) : undefined}
            allLabel={`Mark every file of ${t.title} viewed`}
          />
          {expanded
            ? t.sections.map((s) => {
                const sl = s.files.filter(vis);
                if (sl.length === 0) return null;
                if (s.label === null) {
                  return (
                    <ul key={s.kind} className="rv-rows">
                      {sl.map((f) => rowFor(f, 0))}
                    </ul>
                  );
                }
                const skey = `${key}:${s.kind}`;
                const sOpen = isOpen(skey);
                return (
                  <div key={s.kind} className="rv-sub">
                    <Heading
                      tag="div"
                      level={0}
                      label={`${s.label} · ${s.files.filter((f) => inFilter.has(f.path)).length}`}
                      open={sOpen}
                      onToggleOpen={() => flip(skey)}
                      allLabel={`${s.label} of ${t.title}`}
                    />
                    {sOpen ? <ul className="rv-rows">{sl.map((f) => rowFor(f, 0))}</ul> : null}
                  </div>
                );
              })
            : null}
        </section>,
      );
    }
    if (picked === null) {
      const extra = g.extra.filter(shown);
      if (extra.length) {
        const key = "plan:extra";
        const open = isOpen(key);
        const tl = tally(g.extra, viewed);
        const toTick = unviewed(g.extra, viewed);
        sections.push(
          <section key={key} className="rv-group" data-extra="" aria-label="Not in the plan">
            <Heading
              tag="h3"
              level={0}
              label="Not in the plan"
              open={open}
              onToggleOpen={() => flip(key)}
              tallyText={`${tl.viewed}/${tl.total}`}
              onAll={toTick.length ? () => onToggle(toTick, true) : undefined}
              allLabel="Mark every file not in the plan viewed"
            />
            {open ? <ul className="rv-rows">{extra.map((f) => rowFor(f, 0))}</ul> : null}
          </section>,
        );
      }
      const locks = g.locks.filter(shown);
      if (locks.length) {
        const key = "plan:locks";
        const open = isOpen(key, false);
        sections.push(
          <section key={key} className="rv-group" aria-label="Lock files">
            <Heading
              tag="h3"
              level={0}
              label="Lock files"
              detail={`${g.locks.length} · not counted`}
              open={open}
              onToggleOpen={() => flip(key, false)}
              allLabel="Lock files"
            />
            {open ? <ul className="rv-rows">{locks.map((f) => rowFor(f, 0))}</ul> : null}
          </section>,
        );
      }
    }
    anyShown = sections.length > 0;
    body = sections;
  } else {
    const groups = groupByType(filtered, settings.typeOrder);
    const sections: React.ReactNode[] = [];
    for (const g of groups) {
      const list = g.files.filter(shown);
      if (list.length === 0) continue;
      const key = `type:${g.kind}`;
      const dflt = g.counted; // Lock files start collapsed
      const headed = !g.counted || headings;
      const expanded = !headed || isOpen(key, dflt);
      const t = tally(g.files, viewed);
      const toTick = unviewed(g.files, viewed);
      const rows: React.ReactNode[] = [];
      const push = (f: ReviewFile) =>
        rows.push(
          <Row
            key={f.path}
            file={f}
            selected={f.path === selected}
            level={0}
            showDir={!g.runs}
            {...rowProps}
          />,
        );
      if (expanded) {
        if (g.runs) {
          for (const r of g.runs) {
            const rl = r.files.filter(shown);
            if (rl.length === 0) continue;
            rows.push(
              <li key={`run:${r.dir}`} className="rv-run" title={r.dir ? `${r.dir}/` : "Top level"}>
                {r.label}
              </li>,
            );
            for (const f of rl) push(f);
          }
        } else {
          for (const f of list) push(f);
        }
      }
      sections.push(
        <section key={key} className="rv-group" aria-label={headed ? undefined : "Files"}>
          {headed ? (
            <Heading
              tag="h3"
              level={0}
              label={g.label}
              detail={g.counted ? undefined : `${g.files.length} · not counted`}
              open={expanded}
              onToggleOpen={() => flip(key, dflt)}
              tallyText={g.counted ? `${t.viewed}/${t.total}` : undefined}
              onAll={g.counted && toTick.length ? () => onToggle(toTick, true) : undefined}
              allLabel={`Mark every ${g.label} file viewed`}
            />
          ) : null}
          {expanded ? <ul className="rv-rows">{rows}</ul> : null}
        </section>,
      );
    }
    anyShown = sections.length > 0;
    body = sections;
  }

  return (
    <div className="rv-list">
      <div className="rv-list-top">
        <div className="rv-prog">
          <progress value={prog.viewed} max={Math.max(1, prog.total)} aria-label="Files viewed" />
          <p className="rv-prog-text">
            {prog.viewed} of {prog.total} files viewed · {prog.viewedLines} of {prog.lines} lines
          </p>
        </div>
        {plan?.bar}
        <div className="rv-filter">
          <input
            type="search"
            aria-label="Filter files"
            placeholder="Filter files"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <ListMenu settings={settings} onChange={onSettings} plan={!!plan?.topics} />
        </div>
        {settings.groupBy === "plan" && allGroups && allGroups.topics.length > 1 ? (
          <TopicPicker groups={allGroups} topic={plan?.topic ?? null} onTopic={plan?.onTopic} />
        ) : null}
      </div>
      <div className="rv-scroll">
        {filtered.length === 0 ? (
          <p className="empty">No files match.</p>
        ) : !anyShown ? (
          <p className="empty">Every file is viewed.</p>
        ) : (
          body
        )}
      </div>
      <p className="sr-only" role="status" aria-live="polite">
        {query ? `${filtered.length} of ${files.length} files match` : ""}
      </p>
    </div>
  );
}

export { isLock };
