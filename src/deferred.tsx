import { Component, Suspense, use, type ComponentType, type ReactNode } from "react";
import { appUpdated } from "./appUpdated";

// Secondary views (Submissions, Timeline, Analytics, the theme designer) load on their own, so
// opening a novel doesn't wait for them (docs/design/split-novel-view.md). A failed load is
// kept until something asks to try again (the view's "Try again", or warming once the
// connection returns): then the module is really imported again, unlike React.lazy, which
// would show the same rejected promise forever. Keeping it until then matters: React renders
// a failed view again to show the error, and a fresh import on every render would never stop.

export interface Loader<M> {
  /** The module: the one already loaded, the load in progress, or the last failure. */
  load(): Promise<M>;
  /** As load, but a failed load is tried again. */
  reload(): Promise<M>;
  /** The module once it has loaded, so later renders don't suspend at all. */
  loaded(): M | undefined;
}

const forgetters = new Set<() => void>();

/** Lets every failed load be tried again on its next use. */
export function retryFailedLoads() {
  forgetters.forEach((forget) => forget());
}

export function retryable<M>(importer: () => Promise<M>): Loader<M> {
  let pending: Promise<M> | undefined;
  let failed = false;
  let module: M | undefined;
  const forgetFailure = () => {
    if (failed) pending = undefined;
    failed = false;
  };
  forgetters.add(forgetFailure);
  const load = () => {
    if (pending) return pending;
    const attempt = importer().then(
      (m) => {
        module = m;
        settled(attempt, "fulfilled", m);
        return m;
      },
      (e: unknown) => {
        failed = true;
        settled(attempt, "rejected", e);
        throw e;
      },
    );
    pending = attempt;
    return attempt;
  };
  return {
    load,
    reload() {
      forgetFailure();
      return load();
    },
    loaded: () => module,
  };
}

/**
 * Marks a promise as settled the way React's use() reads it, so a view whose module has
 * already loaded (warmed in the background, say) renders at once instead of suspending for a
 * moment and flashing its loading message.
 */
function settled(promise: Promise<unknown>, status: "fulfilled" | "rejected", result: unknown) {
  Object.assign(promise, status === "fulfilled" ? { status, value: result } : { status, reason: result });
}

/**
 * A component that renders the export `pick` chooses from a loader's module, suspending while
 * it loads. The module keeps its named exports; tests can still import them directly.
 */
export function deferredView<M, P extends object>(loader: Loader<M>, pick: (m: M) => ComponentType<P>) {
  function Deferred(props: P) {
    const module = use(loader.load());
    const View = pick(module);
    return <View {...props} />;
  }
  return Deferred;
}

interface BoundaryProps {
  /** What the writer was opening, as it reads in a sentence: "Timeline", "The theme designer". */
  name: string;
  /** Shown while the code loads. */
  loading: string;
  /** The way out, e.g. a "Back to Write" button. */
  leave: ReactNode;
  children: ReactNode;
}

/**
 * Loading and failure for one deferred view. Only the view is replaced: the desk around it,
 * and any chapter draft, stay as they are.
 */
export class DeferredBoundary extends Component<BoundaryProps, { error?: Error; updated?: boolean }> {
  state: { error?: Error; updated?: boolean } = {};

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  // The load may have failed because this page is from before a deploy.
  componentDidCatch(error: Error) {
    void appUpdated().then((updated) => {
      if (updated && this.state.error === error) this.setState({ updated });
    });
  }

  retry = () => {
    retryFailedLoads();
    this.setState({ error: undefined });
  };

  render() {
    const { error, updated } = this.state;
    const { name, loading, leave, children } = this.props;
    if (error) {
      return (
        <div className="screen-message" role="alert">
          <p>{name} didn't open.</p>
          <p className="screen-message-detail">
            {updated
              ? "Lantern has been updated since you opened this page. Reload to use the new version."
              : "Its part of Lantern didn't load. Check your connection, then try again."}
          </p>
          <p>
            {updated ? (
              <button className="btn" onClick={() => window.location.reload()}>
                Reload
              </button>
            ) : (
              <button className="btn" onClick={this.retry}>
                Try again
              </button>
            )}{" "}
            {leave}
          </p>
        </div>
      );
    }
    return <Suspense fallback={<div className="screen-message">{loading}</div>}>{children}</Suspense>;
  }
}
