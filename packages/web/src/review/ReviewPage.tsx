import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation, useSearch } from "wouter";
import { SkipLink, Splitter } from "../components";
import { hrefs } from "../layouts/shared/routes";
import { isTyping, useShell } from "../layouts/shared/useShell";
import { setDocTitle } from "../lib/docTitle";
import { usePaneSize } from "../lib/panes";
import { readStored, writeStored } from "../lib/storage";
import type { AskContext } from "./ask/useAskLayer";
import { useQuestions } from "./ask/useQuestions";
import { DiffPane } from "./DiffPane";
import { parseReviewTarget, type ReviewTarget } from "./lib/review-id";
import { useViewSettings } from "./lib/viewSettings";
import { FileList } from "./list/FileList";
import { isChanged, isViewed, listOrder, unviewed } from "./list/model";
import { groupByPlan, planOrder } from "./list/plan";
import { scrollToNextChange } from "./pane/changeBlocks";
import { useDiffMode, useLayoutChoice } from "./pane/layout";
import { usePlanView } from "./plan/usePlanView";
import { ReviewBar } from "./ReviewBar";
import { ReviewHeader } from "./ReviewHeader";
import { ShortcutsDialog } from "./ShortcutsDialog";
import { isLocalData } from "./types";
import { useNewCommits, useReviewData, useViewed } from "./useReviewData";
import "../styles/review.css";

const COLLAPSED_KEY = "axiom.pane.review-files.collapsed";
/** Below this width the file list is an overlay on the diff (spec 09, item 3). */
const NARROW = "(max-width: 899px)";
const narrow = () => typeof matchMedia === "function" && matchMedia(NARROW).matches;

/** `/review/:id`: one PR, MR or local branch. */
export function ReviewPage({ id }: { id: string }) {
  const target = useMemo(() => parseReviewTarget(id), [id]);
  const [, navigate] = useLocation();
  const search = useSearch();
  // A local review opened with a short id (`local:<path>`) is read as it was opened, and the
  // address is replaced by the full id the server answers with: `from` is what the page was
  // opened with, `to` the id now in the address. The page is not loaded again for it.
  const [alias, setAlias] = useState<{ from: string; to: string } | null>(null);

  // A link that names the same PR in another form (a URL) is sent to the canonical id.
  useEffect(() => {
    if (target && target.id !== id) navigate(hrefs.reviewOf(target.id), { replace: true });
  }, [target, id, navigate]);
  useEffect(() => {
    if (alias && id !== alias.to && id !== alias.from) setAlias(null);
  }, [alias, id]);

  if (!target || target.id !== id) return <NotAReview />;
  const opened = (alias?.to === id ? parseReviewTarget(alias.from) : null) ?? target;
  return (
    <Review
      key={opened.id}
      target={opened}
      onCanonical={(to) => {
        setAlias({ from: opened.id, to });
        navigate(`${hrefs.reviewOf(to)}${search ? `?${search}` : ""}`, { replace: true });
      }}
    />
  );
}

function NotAReview({ message = "Not a PR or MR link." }: { message?: string }) {
  useShell();
  return (
    <div className="rv-app rv-start">
      <SkipLink />
      <ReviewBar />
      <main className="rv-start-main" id="main" tabIndex={-1} aria-label="Review">
        <p className="rv-paste-error" role="alert">
          {message}
        </p>
        <p>
          <Link href={hrefs.review}>Back to Review</Link>
        </p>
      </main>
    </div>
  );
}

function Review({
  target: opened,
  onCanonical,
}: {
  target: ReviewTarget;
  onCanonical: (id: string) => void;
}) {
  useShell();
  const [settings, setSettings] = useViewSettings();
  const isLocal = opened.platform === "local";
  const uncommitted = isLocal && settings.uncommitted;
  // The full id the server answered with for a local review opened by a short one.
  const [canon, setCanon] = useState<string | undefined>();
  const load = useReviewData(opened.id, settings.diffView, uncommitted, canon);
  const { data } = load;
  const answered = data && isLocalData(data) ? data.pr.id : undefined;
  const replaceAddress = useRef(onCanonical);
  replaceAddress.current = onCanonical;
  useEffect(() => {
    if (!answered || answered === opened.id) return;
    setCanon(answered);
    replaceAddress.current(answered);
  }, [answered, opened.id]);
  // From here on every call (viewed, plan, questions, file text) names the full id.
  const target = useMemo(
    () => (canon ? (parseReviewTarget(canon) ?? opened) : opened),
    [canon, opened],
  );
  const [problem, setProblem] = useState<string | null>(null);
  const [reloads, setReloads] = useState(0);
  const viewed = useViewed(target.id, reloads, setProblem);
  const moved = useNewCommits(
    target.id,
    data?.pr.headSha,
    data && isLocalData(data)
      ? { token: data.pr.headToken, uncommitted: data.pr.uncommitted.on }
      : undefined,
  );
  const [, navigate] = useLocation();
  const search = useSearch();
  const wanted = new URLSearchParams(search.split("#")[0]).get("file");

  const pane = usePaneSize("review-files", {
    default: 288,
    min: 200,
    max: () => Math.max(200, Math.min(560, Math.round(window.innerWidth * 0.5))),
  });
  const [closed, setClosedState] = useState(() => {
    const stored = readStored(COLLAPSED_KEY);
    return stored === null ? narrow() : stored === "1";
  });
  const setClosed = useCallback((v: boolean, remember = true) => {
    setClosedState(v);
    if (remember) writeStored(COLLAPSED_KEY, v ? "1" : "0");
  }, []);

  // The title: "Review · <title> · Axiom" (useShell adds the rest).
  const title = data
    ? isLocalData(data)
      ? `${data.pr.repoName}: ${data.pr.branch}`
      : data.pr.title
    : undefined;
  useEffect(() => {
    setDocTitle(title ?? null);
    return () => setDocTitle(null);
  }, [title]);

  // `[` folds the file list (not while typing).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "[" || isTyping(e) || e.metaKey || e.ctrlKey || e.altKey) return;
      e.preventDefault();
      setClosedState((c) => {
        writeStored(COLLAPSED_KEY, c ? "0" : "1");
        return !c;
      });
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const files = data?.diff.files;
  // Selection: ?file= if it names a file; otherwise the first unviewed file in the list's order,
  // else the first. The default is chosen once the ticks are known and then stays put.
  const [auto, setAuto] = useState<string | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: chosen once per loaded diff.
  useEffect(() => {
    if (!files || !viewed.ready) return;
    if (auto !== null && files.some((f) => f.path === auto)) return;
    const order = listOrder(
      files,
      settings.groupBy === "folder" ? "folder" : "type",
      settings.typeOrder,
    );
    const first = order.find((f) => !isViewed(f, viewed.marks)) ?? order[0];
    setAuto(first?.path ?? null);
  }, [files, viewed.ready]);
  const selectedPath =
    files?.find((f) => f.path === wanted)?.path ??
    (auto && files?.some((f) => f.path === auto) ? auto : null);
  const selected = files?.find((f) => f.path === selectedPath) ?? null;

  const reviewHref = hrefs.reviewOf(target.id);
  const hrefFor = useCallback(
    (path: string) => `${reviewHref}?file=${encodeURIComponent(path)}`,
    [reviewHref],
  );
  const diffRef = useRef<HTMLElement | null>(null);
  const [paneEl, setPaneEl] = useState<HTMLElement | null>(null);
  const paneRef = useCallback((n: HTMLElement | null) => {
    diffRef.current = n;
    setPaneEl(n);
  }, []);
  const [layout, setLayout] = useLayoutChoice();
  const { mode, locked } = useDiffMode(paneEl, layout, selected?.status);
  const select = useCallback(
    (path: string) => {
      navigate(hrefFor(path), { replace: true });
      diffRef.current?.scrollTo?.({ top: 0 });
      diffRef.current?.scrollIntoView?.({ block: "nearest" });
      if (narrow()) setClosed(true, false);
    },
    [navigate, hrefFor, setClosed],
  );

  // The reading plan: its bar, topics and picker (R6). `plan.settings` falls back from By reading
  // plan to By type until a plan exists.
  const plan = usePlanView({
    id: target.id,
    headSha: data?.pr.headSha,
    files,
    viewed: viewed.marks,
    settings,
    onSettings: setSettings,
    selectedPath,
    select,
    uncommitted,
  });

  // Previous / Next (and later j/k) follow the list's order: the plan's order when the list is
  // grouped by reading plan, otherwise By type or By folder.
  const shown = plan.settings;
  const topics = plan.view.topics;
  const order = useMemo(() => {
    if (!files) return [];
    if (shown.groupBy === "plan" && topics) {
      return planOrder(groupByPlan(files, topics)).map((f) => f.path);
    }
    return listOrder(files, shown.groupBy === "folder" ? "folder" : "type", shown.typeOrder).map(
      (f) => f.path,
    );
  }, [files, shown.groupBy, shown.typeOrder, topics]);

  // Keys (spec 10, Keyboard): j k ] v s ?. `[` is handled above; `Esc` closes the panel natively.
  const [keys, setKeys] = useState(false);
  const live = { files, order, selected, locked, mode, marks: viewed.marks };
  const latest = useRef(live);
  latest.current = live;
  const toggleViewed = viewed.toggle;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isTyping(e) || e.metaKey || e.ctrlKey || e.altKey) return;
      const now = latest.current;
      const files = now.files;
      if (e.key === "?") {
        e.preventDefault();
        setKeys((k) => !k);
        return;
      }
      if (!files || e.key.length !== 1 || !"jk]vs".includes(e.key)) return;
      e.preventDefault();
      const at = now.selected ? now.order.indexOf(now.selected.path) : -1;
      if (e.key === "j" || e.key === "k") {
        const to =
          now.order[
            at < 0 ? (e.key === "j" ? 0 : now.order.length - 1) : at + (e.key === "j" ? 1 : -1)
          ];
        if (to) select(to);
      } else if (e.key === "]") {
        if (diffRef.current) scrollToNextChange(diffRef.current);
      } else if (e.key === "s") {
        if (!now.locked) setLayout(now.mode === "split" ? "unified" : "split");
      } else if (now.selected) {
        const f = now.selected;
        if (isViewed(f, now.marks)) return toggleViewed([f], false);
        toggleViewed([f], true);
        // Next unviewed file that is not a lock file, in display order, wrapping around.
        const open = new Set(unviewed(files, now.marks).map((x) => x.path));
        open.delete(f.path);
        const n = now.order.length;
        for (let i = 1; i < n; i++) {
          const p = now.order[(Math.max(at, 0) + i) % n];
          if (p && open.has(p)) return select(p);
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [select, setLayout, toggleViewed]);
  // Questions about lines (R7): hidden entirely when AI is off.
  const questions = useQuestions(target.id, uncommitted);
  const askContext = useMemo<AskContext | undefined>(
    () =>
      questions && data
        ? {
            state: questions,
            target,
            headSha: data.pr.headSha,
            changed: new Set(data.diff.files.map((f) => f.path)),
            openFile: select,
          }
        : undefined,
    [questions, data, target, select],
  );

  const reload = () => {
    setProblem(null);
    setReloads((n) => n + 1);
    load.reload();
  };

  const where = target.platform === "github" ? "GitHub" : "GitLab";
  const what = target.platform === "github" ? "PR" : target.platform === "gitlab" ? "MR" : "branch";

  return (
    <div className="rv-app" data-files={closed ? "closed" : "open"}>
      <SkipLink />
      <ReviewBar />
      <div className="rv-notices">
        {moved ? (
          <div className="rv-notice" role="status">
            <span>
              {isLocal
                ? "The branch changed since you opened this."
                : "New commits were pushed since you opened this."}
            </span>
            <button type="button" className="btn sm" onClick={reload}>
              Reload
            </button>
          </div>
        ) : null}
        {data?.diff.note ? (
          <p className="rv-notice" role="status">
            {/^Showing the real diff/.test(data.diff.note)
              ? data.diff.note
              : `Showing the real diff: ${data.diff.note}`}
          </p>
        ) : null}
        {data?.diff.truncated && !isLocal ? (
          <p className="rv-notice" role="status">
            {where} listed {data.diff.files.length} of this {what}'s files; the rest are on {where}.
          </p>
        ) : null}
        {load.reloadError ? (
          <div className="rv-notice rv-error" role="alert">
            <span>{load.reloadError}</span>
            <button type="button" className="btn sm" onClick={reload}>
              Try again
            </button>
          </div>
        ) : null}
        {problem ? (
          <div className="rv-notice rv-error" role="alert">
            <span>{problem}</span>
            <button type="button" className="btn sm ghost" onClick={() => setProblem(null)}>
              Dismiss
            </button>
          </div>
        ) : null}
      </div>
      {data ? (
        <ReviewHeader
          data={data}
          filesOpen={!closed}
          onToggleFiles={() => setClosed(!closed)}
          settings={settings}
          onSettings={setSettings}
          mode={mode}
          modeLocked={locked}
          onMode={setLayout}
          onShortcuts={() => setKeys((k) => !k)}
        />
      ) : null}
      {!data ? (
        <main className="rv-state" id="main" tabIndex={-1} aria-label="Review">
          {load.error ? (
            <div className="rv-notice rv-error" role="alert">
              <span>{load.error}</span>
              <button type="button" className="btn sm" onClick={load.reload}>
                Try again
              </button>
            </div>
          ) : (
            <p className="empty" role="status">
              Loading the {what}'s files…
            </p>
          )}
        </main>
      ) : data.diff.files.length === 0 ? (
        <main className="rv-state" id="main" tabIndex={-1} aria-label="Review">
          <p className="empty">
            No changed files. <Link href={hrefs.review}>Back to Review</Link>
          </p>
        </main>
      ) : (
        <div className="rv-layout" data-closed={closed ? "" : undefined}>
          <aside className="rv-files" id="rv-files-list" aria-label="Files">
            <FileList
              files={data.diff.files}
              viewed={viewed.marks}
              selected={selectedPath}
              settings={plan.settings}
              onSettings={setSettings}
              plan={plan.view}
              onSelect={select}
              onToggle={viewed.toggle}
              hrefFor={hrefFor}
            />
            {closed ? null : (
              <Splitter pane={pane} axis="col" edge="end" label="Resize file list" />
            )}
          </aside>
          <main className="rv-main" id="main" tabIndex={-1} ref={paneRef} aria-label="Diff">
            {selected ? (
              <DiffPane
                key={`${selected.path}:${selected.contentKey}`}
                file={selected}
                target={target}
                diff={data.diff}
                settings={settings}
                mode={mode}
                order={order}
                onSelect={select}
                changedSince={isChanged(selected, viewed.marks)}
                viewed={{
                  checked: isViewed(selected, viewed.marks),
                  onChange: (c) => viewed.toggle([selected], c),
                }}
                ask={askContext}
              />
            ) : (
              <p className="empty">Choose a file.</p>
            )}
          </main>
        </div>
      )}
      {keys ? <ShortcutsDialog onClose={() => setKeys(false)} /> : null}
    </div>
  );
}
