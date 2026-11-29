import { useCallback, useMemo } from "react";
import {
  api,
  type NewMemoryBody,
  type ParentKind,
  type Settings,
  type WorkItemChanges,
} from "../api";
import type { TaskSize, TaskStatus, TopicStatus, WorkItemStatus } from "../lib/domain";
import { useAxiom } from "./DataProvider";

/** The owner's writes. Each reports a failure to the banner and asks for a refetch. */
export function useActions() {
  const { refresh, reportError, applySettings } = useAxiom();

  const run = useCallback(
    async (fn: () => Promise<unknown>): Promise<boolean> => {
      try {
        await fn();
        return true;
      } catch (e) {
        reportError(e);
        return false;
      } finally {
        refresh();
      }
    },
    [refresh, reportError],
  );

  return useMemo(
    () => ({
      open: (slug: string) => run(() => api.open(slug)),
      setMuted: (slug: string, muted: boolean) => run(() => api.mute(slug, muted)),
      setFavorite: (slug: string, on: boolean) => run(() => api.setFavorite(slug, on)),
      setDeskHidden: (slug: string, hidden: boolean) => run(() => api.setDeskHidden(slug, hidden)),
      setStewardEnabled: (slug: string, enabled: boolean) =>
        run(() => api.setStewardEnabled(slug, enabled)),
      setDeskOrder: (slugs: string[]) => run(() => api.setDeskOrder(slugs)),
      markStale: (slug: string) => run(() => api.markStale(slug)),
      dismissStalePrompt: (slug: string) => run(() => api.dismissStalePrompt(slug)),
      setTaskStatus: (slug: string, key: string, status: TaskStatus) =>
        run(() => api.setTaskStatus(slug, key, status)),
      setTaskSize: (slug: string, key: string, size: TaskSize | null) =>
        run(() => api.setTaskSize(slug, key, size)),
      setTopicStatus: (slug: string, status: TopicStatus) =>
        run(() => api.setTopicStatus(slug, status)),
      addParent: (slug: string, kind: ParentKind, parent: string) =>
        run(() => api.addParent(slug, kind, parent)),
      removeParent: (slug: string, kind: ParentKind, parent: string) =>
        run(() => api.removeParent(slug, kind, parent)),
      updateWorkItem: (kind: ParentKind, slug: string, changes: WorkItemChanges) =>
        run(() => api.updateWorkItem(kind, slug, changes)),
      setWorkItemStatus: (kind: ParentKind, slug: string, status: WorkItemStatus) =>
        run(() => api.setWorkItemStatus(kind, slug, status)),
      addTicketEpic: (ticket: string, epic: string) => run(() => api.addTicketEpic(ticket, epic)),
      removeTicketEpic: (ticket: string, epic: string) =>
        run(() => api.removeTicketEpic(ticket, epic)),
      confirmMonitor: (id: number) => run(() => api.confirmMonitor(id)),
      deleteEntry: (id: number) => run(() => api.deleteEntry(id)),
      answerSteward: (id: number, text: string) => run(() => api.answerStewardItem(id, text)),
      dismissSteward: (id: number) => run(() => api.dismissStewardItem(id)),
      adoptSteward: (id: number) => run(() => api.adoptStewardFix(id)),
      discardSteward: (id: number) => run(() => api.discardStewardFix(id)),
      undoSteward: (id: number) => run(() => api.undoStewardAction(id)),
      addMemory: (body: NewMemoryBody) => run(() => api.addMemory(body)),
      editMemory: (id: number, text: string) => run(() => api.editMemory(id, text)),
      retireMemory: (id: number) => run(() => api.retireMemory(id)),
      restoreMemory: (id: number) => run(() => api.restoreMemory(id)),
      deleteMemory: (id: number) => run(() => api.deleteMemory(id)),
      tidyUpMemory: () => run(() => api.tidyUpMemory()),
      runStewardNow: () => run(() => api.runStewardNow()),
      saveSettings: (patch: Partial<Settings>) =>
        run(async () => applySettings(await api.putSettings(patch))),
    }),
    [run, applySettings],
  );
}

export type Actions = ReturnType<typeof useActions>;
