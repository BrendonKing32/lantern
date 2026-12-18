import { useEffect, useState } from "react";
import { api } from "../api";
import { localDay } from "../when";

// Kept apart from SubmissionsView, which loads on its own: importing it here would bring it back
// into the novel view's download.

export const overdueWords = (count: number) => `${count} ${count === 1 ? "reply" : "replies"} overdue`;

/**
 * Overdue replies for this novel, shown on the Submissions button outside the view. Absent
 * offline. Submissions reports a new count after a change.
 */
export function useOverdueReplies(projectId: string) {
  const [overdueCount, setOverdueCount] = useState(0);
  useEffect(() => {
    api.submissionsDue(localDay()).then(
      (due) => setOverdueCount(due.find((d) => d.project_id === projectId)?.overdue ?? 0),
      () => setOverdueCount(0),
    );
  }, [projectId]);
  return [overdueCount, setOverdueCount] as const;
}
