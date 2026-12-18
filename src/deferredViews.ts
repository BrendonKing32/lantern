import { deferredView, retryable } from "./deferred";

// The secondary views, each its own dynamic entry point. Nothing may import these modules
// statically, or they would join the app's initial download again.
export const submissionsLoader = retryable(() => import("./components/SubmissionsView"));
export const timelineLoader = retryable(() => import("./components/TimelineView"));
/** Analytics, with Book. */
export const analyticsLoader = retryable(() => import("./components/AnalyticsView"));
export const themeDesignerLoader = retryable(() => import("./components/ThemeDesigner"));

/** Every deferred view, for warming in the background (src/warm.ts). */
export const deferredLoaders = [submissionsLoader, timelineLoader, analyticsLoader, themeDesignerLoader];

export const SubmissionsView = deferredView(submissionsLoader, (m) => m.SubmissionsView);
export const TimelineView = deferredView(timelineLoader, (m) => m.TimelineView);
export const AnalyticsView = deferredView(analyticsLoader, (m) => m.AnalyticsView);
export const ThemeDesigner = deferredView(themeDesignerLoader, (m) => m.ThemeDesigner);
