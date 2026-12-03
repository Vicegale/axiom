import { useMemo, useState } from "react";
import type { ViewSettings } from "../lib/viewSettings";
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
        <div className="rv-filter">
          <input
            type="search"
            aria-label="Filter files"
            placeholder="Filter files"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <ListMenu settings={settings} onChange={onSettings} />
        </div>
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
