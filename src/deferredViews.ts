import { deferredView, retryable } from "./deferred";
import { chapterSplitterLoader } from "./chapterSplitter";
import { sceneParserLoader } from "./sceneParser";

// The secondary views, each its own dynamic entry point. Nothing may import these modules
// statically, or they would join the app's initial download again.
export const submissionsLoader = retryable(() => import("./components/SubmissionsView"));
export const timelineLoader = retryable(() => import("./components/TimelineView"));
/** Analytics, with Book. */
export const analyticsLoader = retryable(() => import("./components/AnalyticsView"));
export const themeDesignerLoader = retryable(() => import("./components/ThemeDesigner"));
/** The Story Guide's **Map**. */
export const relationshipMapLoader = retryable(() => import("./components/RelationshipMap"));
/** **Export → Style sheet**. */
export const styleSheetLoader = retryable(() => import("./components/StyleSheetView"));
/** A series' own Story Guide, opened from the shelf or a novel in the series. */
export const seriesGuideLoader = retryable(() => import("./components/SeriesGuideView"));
/** Search series, opened from the shelf or another series page. */
export const seriesSearchLoader = retryable(() => import("./components/SeriesSearchView"));
/** A series' timeline, opened from the shelf or another series page. */
export const seriesTimelineLoader = retryable(() => import("./components/SeriesTimelineView"));

/** Every deferred view, and the code the editor and chapter list load on their own, for warming in the background (src/warm.ts). */
export const deferredLoaders = [submissionsLoader, timelineLoader, analyticsLoader, themeDesignerLoader, relationshipMapLoader, styleSheetLoader, seriesGuideLoader, seriesSearchLoader, seriesTimelineLoader, sceneParserLoader, chapterSplitterLoader];

export const SubmissionsView = deferredView(submissionsLoader, (m) => m.SubmissionsView);
export const TimelineView = deferredView(timelineLoader, (m) => m.TimelineView);
export const AnalyticsView = deferredView(analyticsLoader, (m) => m.AnalyticsView);
export const ThemeDesigner = deferredView(themeDesignerLoader, (m) => m.ThemeDesigner);
export const RelationshipMap = deferredView(relationshipMapLoader, (m) => m.RelationshipMap);
export const StyleSheetView = deferredView(styleSheetLoader, (m) => m.StyleSheetView);
export const SeriesGuideView = deferredView(seriesGuideLoader, (m) => m.SeriesGuideView);
export const SeriesSearchView = deferredView(seriesSearchLoader, (m) => m.SeriesSearchView);
export const SeriesTimelineView = deferredView(seriesTimelineLoader, (m) => m.SeriesTimelineView);
