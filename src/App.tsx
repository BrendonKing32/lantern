import { Component, lazy, Suspense, type ReactNode } from "react";
import { navigate, useRoute } from "./router";
import { ProjectList } from "./components/ProjectList";
import { PublicShareView } from "./components/PublicShareView";
import { Changelog } from "./components/Changelog";
import { SeriesGuideView, SeriesSearchView, SeriesTimelineView, ThemeDesigner } from "./deferredViews";
import { DeferredBoundary } from "./deferred";
import { SyncNotice } from "./components/SyncNotice";
import { LockGate, useLocked } from "./components/LockScreen";

// The novel view brings the editor (CodeMirror, grammar checks, drag-and-drop),
// which is most of the app's code, so it loads on its own when a novel opens.
// main.tsx also fetches it once the page has loaded, so it opens instantly and
// the service worker keeps it for offline use.
export const loadProjectView = () => import("./components/ProjectView");
const ProjectView = lazy(() => loadProjectView().then((m) => ({ default: m.ProjectView })));

export function App() {
  const { projectId, chapterId, open, find, findOccurrence, shareToken, changelog, themes, seriesGuide, seriesSearch, seriesTimeline } = useRoute();
  const locked = useLocked();
  if (shareToken) return <PublicShareView token={shareToken} />;
  // While locked nothing else is mounted, so no writing sits in the page to be uncovered.
  if (locked) return <LockGate />;
  return (
    <>
      {changelog ? (
        <Changelog />
      ) : themes ? (
        <DeferredBoundary
          name="The theme designer"
          loading="Opening the theme designer…"
          leave={
            <button className="btn btn-quiet" onClick={() => navigate()}>
              Back to shelf
            </button>
          }
        >
          <ThemeDesigner />
        </DeferredBoundary>
      ) : seriesGuide ? (
        <DeferredBoundary
          name="The series Story Guide"
          loading="Opening the series guide…"
          leave={
            <button className="btn btn-quiet" onClick={() => navigate()}>
              Back to shelf
            </button>
          }
        >
          <SeriesGuideView key={`${seriesGuide.seriesId}:${seriesGuide.entryId ?? ""}`} {...seriesGuide} />
        </DeferredBoundary>
      ) : seriesSearch ? (
        <DeferredBoundary
          name="Search series"
          loading="Opening the series search…"
          leave={
            <button className="btn btn-quiet" onClick={() => navigate()}>
              Back to shelf
            </button>
          }
        >
          <SeriesSearchView key={seriesSearch.seriesId} {...seriesSearch} />
        </DeferredBoundary>
      ) : seriesTimeline ? (
        <DeferredBoundary
          name="The series timeline"
          loading="Opening the series timeline…"
          leave={
            <button className="btn btn-quiet" onClick={() => navigate()}>
              Back to shelf
            </button>
          }
        >
          <SeriesTimelineView key={seriesTimeline.seriesId} {...seriesTimeline} />
        </DeferredBoundary>
      ) : projectId ? (
        <OpenFailed key={projectId}>
          <Suspense fallback={<div className="screen-message">Opening…</div>}>
            <ProjectView projectId={projectId} chapterId={chapterId} open={open} find={find} findOccurrence={findOccurrence} />
          </Suspense>
        </OpenFailed>
      ) : (
        <ProjectList />
      )}
      <SyncNotice />
      <LockGate />
    </>
  );
}

// Without this, a novel view that can't load (offline before the editor was
// ever saved on this device, say) would leave a blank page.
export class OpenFailed extends Component<{ children: ReactNode }, { error?: Error }> {
  state: { error?: Error } = {};

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <div className="screen-message" role="alert">
        <p>This novel didn't open.</p>
        <p className="screen-message-detail">{error.message}</p>
        <button className="btn" onClick={() => window.location.reload()}>
          Try again
        </button>
      </div>
    );
  }
}
