import { Router, useRoute } from "wouter";
import { LiveAnnouncer } from "./components";
import { UpdateBanner } from "./components/UpdateBanner";
import { DataProvider, useAxiom } from "./data/DataProvider";
import { BoardShell } from "./layouts/board/BoardShell";
import { ConsoleShell } from "./layouts/console/ConsoleShell";
import { InboxShell } from "./layouts/inbox/InboxShell";
import { reviewIdFromParam } from "./layouts/shared/routes";
import { DeskPage } from "./pages/DeskPage";
import { StewardMemoryPage } from "./pages/StewardMemoryPage";
import { StewardPage } from "./pages/StewardPage";
import { ReviewPage } from "./review/ReviewPage";
import { ReviewStartPage } from "./review/ReviewStartPage";

/** The layout the owner chose on the settings page. Every layout shares the routes, so switching
 *  keeps the open topic. */
function Layout() {
  const [onDesk] = useRoute("/desk");
  const [onSteward] = useRoute("/steward");
  const [onMemory] = useRoute("/steward/memory");
  const [onReviewStart] = useRoute("/review");
  const [onReview, reviewParams] = useRoute("/review/:id");
  const { settings, error } = useAxiom();
  // Wait for the setting rather than flashing Inbox first; if settings cannot load, use Inbox.
  if (!settings && !error) return <div className="boot" aria-busy="true" />;
  if (onDesk) return <DeskPage />;
  if (onSteward) return <StewardPage />;
  if (onMemory) return <StewardMemoryPage />;
  if (onReviewStart) return <ReviewStartPage />;
  if (onReview && reviewParams) return <ReviewPage id={reviewIdFromParam(reviewParams.id)} />;
  switch (settings?.layout) {
    case "board":
      return <BoardShell />;
    case "console":
      return <ConsoleShell />;
    default:
      return <InboxShell />;
  }
}

export function App({ router }: { router?: Partial<React.ComponentProps<typeof Router>> }) {
  return (
    <DataProvider>
      <Router {...router}>
        <UpdateBanner />
        <Layout />
        <LiveAnnouncer />
      </Router>
    </DataProvider>
  );
}
