import { useRef } from "react";
import { useModalDialog } from "../modalDialog";

const shortcuts = [
  ["Bold", "Cmd/Ctrl+B", "**text**"],
  ["Italic", "Cmd/Ctrl+I", "*text*"],
  ["Underline", "Cmd/Ctrl+U", "<u>text</u>"],
  ["Strikethrough", "Cmd/Ctrl+Shift+X", "~~text~~"],
  ["Inline code", "Cmd/Ctrl+Shift+C", "`text`"],
  ["Link", "Cmd/Ctrl+K", "[text](url)"],
  ["Heading level 1–6", "Cmd/Ctrl+Alt+1–6", "# text"],
  ["Numbered list", "Cmd/Ctrl+Shift+7", "1. item"],
  ["Bulleted list", "Cmd/Ctrl+Shift+8", "- item"],
  ["Block quote", "Cmd/Ctrl+Shift+.", "> text"],
  ["Scene break", "Cmd/Ctrl+Shift+Enter", "usual scene-break style"],
];

export function MarkdownShortcutsDialog({ onClose }: { onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const handleClose = useModalDialog(ref, onClose);

  return (
    <dialog ref={ref} className="share-dialog" onClose={handleClose} aria-labelledby="markdown-shortcuts-title">
      <div className="share-dialog-body">
        <header className="share-head">
          <div>
            <h2 id="markdown-shortcuts-title">Markdown shortcuts</h2>
            <p>Select text first to format it. Press a formatting shortcut again to remove that style.</p>
          </div>
          <button className="icon-btn" aria-label="Close Markdown shortcuts" onClick={() => ref.current?.close()}>
            <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8" /></svg>
          </button>
        </header>
        <table className="share-reading">
          <thead><tr><th scope="col">Action</th><th scope="col">Shortcut</th><th scope="col">Markdown</th></tr></thead>
          <tbody>
            {shortcuts.map(([action, shortcut, syntax]) => (
              <tr key={action}><th scope="row">{action}</th><td><kbd>{shortcut}</kbd></td><td><code>{syntax}</code></td></tr>
            ))}
          </tbody>
        </table>
        <p className="share-note">Underline uses HTML because Markdown has no standard underline syntax. With no selection, formatting shortcuts place the cursor between the marks.</p>
        <p className="share-note">In Chrome, Edge and Firefox, Cmd/Ctrl+Shift+C also opens the browser's developer tools, and the browser may take the shortcut first. If it does, type backticks around the text instead.</p>
      </div>
    </dialog>
  );
}
