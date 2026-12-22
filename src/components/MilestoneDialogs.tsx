import type { RefObject } from "react";
import { restoreFromMilestone } from "../milestoneRestore";
import { createMilestone } from "../milestones";
import type { ProjectDetail } from "../../shared/types";
import type { EditorControls, SaveState } from "./editorControls";
import { ExportDialog } from "./ExportDialog";
import { MilestoneComparison } from "./MilestoneComparison";
import { MilestonesDialog } from "./MilestonesDialog";
import type { useMilestones } from "./useMilestones";

interface Props {
  projectId: string;
  detail: ProjectDetail;
  milestones: ReturnType<typeof useMilestones>;
  /** Whether the list of milestones is showing. The export and comparison open from their own state. */
  open: boolean;
  onClose: () => void;
  /** The chapter open in Write, if Write is showing. */
  writingId: string | undefined;
  saveState: SaveState;
  editorControls: RefObject<EditorControls | null>;
  /** Fetches the novel again. */
  load: () => void;
}

/** The **Milestones** dialog, a milestone's export and its comparison with now. */
export function MilestoneDialogs({ projectId, detail, milestones: m, open, onClose, writingId, saveState, editorControls, load }: Props) {
  const { milestoneExport, setMilestoneExport, comparison, setComparison, refreshMilestones, addedMilestoneChapters } = m;
  return (
    <>
      {open && <MilestonesDialog
        milestones={m.milestones}
        loadError={m.milestonesError}
        onCreate={async (name, note) => {
          const active = writingId !== undefined ? {
            id: writingId,
            save: async () => {
              if (!editorControls.current?.saveForMilestone || saveState === "loading") {
                throw new Error("Wait for this chapter to finish opening, then try again.");
              }
              await editorControls.current.saveForMilestone();
            },
          } : null;
          await createMilestone(projectId, name, note, active);
          await refreshMilestones();
        }}
        onChanged={refreshMilestones}
        onCompare={(milestone) => {
          const text = writingId !== undefined && saveState !== "loading" && saveState !== "error"
            ? editorControls.current?.text() : undefined;
          setComparison({ milestone, activeText: text !== undefined && writingId !== undefined ? { id: writingId, text } : null });
          onClose();
        }}
        onExport={(milestone) => { onClose(); setMilestoneExport(milestone); }}
        onClose={onClose}
      />}
      {milestoneExport && <ExportDialog detail={detail} milestone={milestoneExport} onClose={() => setMilestoneExport(null)} />}
      {comparison && <MilestoneComparison
        milestone={comparison.milestone}
        detail={detail}
        activeText={comparison.activeText}
        readOnly={comparison.readOnly}
        onClose={() => setComparison(null)}
        onRestore={(chapter, oldId, title, text, expected) => restoreFromMilestone(
          { projectId, comparison, editorControls, addedMilestoneChapters, load },
          { chapter, oldId, title, text, expected },
        )}
      />}
    </>
  );
}
