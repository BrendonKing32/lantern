import type { SceneMeta } from "../../shared/types";

interface Props {
  /** Undefined until the open chapter's cards have loaded, or once the card is gone. */
  scene: SceneMeta | undefined;
  onClose: () => void;
  onOpenScenes: () => void;
}

/** A scene's card, opened from its label in the chapter. */
export function ScenePeek({ scene, onClose, onOpenScenes }: Props) {
  if (!scene) return null;
  return (
    <aside className="history peek" aria-label={`Scene: ${scene.title}`}>
      <header className="history-head">
        <h2 className="history-title">Scene</h2>
        <span className="desk-spacer" />
        <button className="icon-btn" aria-label="Close" title="Close" onClick={onClose}>
          <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8" /></svg>
        </button>
      </header>
      <div className="history-body">
        <h3 className="peek-name">{scene.title}</h3>
        {(scene.pov || scene.location) && <p className="peek-aka">{[scene.pov, scene.location].filter(Boolean).join(" · ")}</p>}
        <div className="peek-body">{scene.summary.trim() || <span className="peek-empty">No notes yet.</span>}</div>
        <button className="btn btn-lamp" onClick={onOpenScenes}>Open Scenes</button>
      </div>
    </aside>
  );
}
