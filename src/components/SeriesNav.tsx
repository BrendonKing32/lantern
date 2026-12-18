import { seriesGuideHash, seriesSearchHash, seriesTimelineHash } from "../router";
import { LanternMark } from "./LanternMark";

// The top of a series page: back to the shelf, and the series' Story Guide, search and timeline.
// Used only by those deferred pages, so it loads with them.

export type SeriesPage = "guide" | "search" | "timeline";

export function SeriesNav({ seriesId, current, children }: { seriesId: string; current: SeriesPage; children?: React.ReactNode }) {
  const link = (page: SeriesPage, href: string, label: string) => (
    <a className="btn btn-quiet" href={href} aria-current={current === page ? "page" : undefined}>{label}</a>
  );
  return (
    <header className="series-guide-top">
      <a className="home-link" href="#/"><LanternMark /> Back to shelf</a>
      {children}
      <nav className="series-nav" aria-label="This series">
        {link("guide", seriesGuideHash({ seriesId }), "Story Guide")}
        {link("search", seriesSearchHash({ seriesId }), "Search series")}
        {link("timeline", seriesTimelineHash({ seriesId }), "Timeline")}
      </nav>
    </header>
  );
}
