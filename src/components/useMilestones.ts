import { useCallback, useEffect, useRef, useState } from "react";
import { api, describeError } from "../api";
import type { ComparedMilestone } from "../milestoneRestore";
import type { ChapterMeta, Milestone } from "../../shared/types";

/**
 * The novel's milestones, the one being exported and the one being compared with now. The list
 * loads when the novel opens and again after reconnecting.
 */
export function useMilestones(projectId: string, disconnected: boolean) {
  const [milestones, setMilestones] = useState<Milestone[]>([]);
  const [milestonesError, setMilestonesError] = useState<string | null>(null);
  const [milestoneExport, setMilestoneExport] = useState<Milestone | null>(null);
  const [comparison, setComparison] = useState<ComparedMilestone | null>(null);
  // Held here rather than with the comparison, so closing it and trying again still finds them.
  const addedMilestoneChapters = useRef(new Map<string, ChapterMeta>());
  const refreshMilestones = useCallback(async () => {
    try {
      setMilestones(await api.milestones(projectId));
      setMilestonesError(null);
    } catch (e) {
      setMilestonesError(describeError(e));
      throw e;
    }
  }, [projectId]);
  useEffect(() => {
    if (!disconnected) void refreshMilestones().catch(() => {});
  }, [refreshMilestones, disconnected]);

  return {
    milestones,
    milestonesError,
    refreshMilestones,
    milestoneExport,
    setMilestoneExport,
    comparison,
    setComparison,
    /** Chapters a restore created but hasn't filled yet (src/milestoneRestore.ts). */
    addedMilestoneChapters: addedMilestoneChapters.current,
  };
}
