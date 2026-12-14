/**
 * Pure operator transition. The caller must compare the displayed revision
 * under the store lock and record the resulting audit event with the change.
 * Kept dependency-free for consumers of the v1 metadata format.
 */
export function reviewPlan(input: {
  id: string;
  phase?: string | null;
  decision: "approve" | "reject";
  feedback?: string;
  readable: boolean;
}) {
  if (input.phase !== "plan_review") {
    throw new Error(
      `Cannot review a plan for ${input.id}: its phase is "${input.phase ?? "<legacy>"}", not plan_review.`,
    );
  }
  const feedback = input.feedback?.trim() ?? "";
  const approved = input.decision === "approve";
  if (!approved && !feedback) {
    throw new Error("Rejecting a plan needs feedback: say what the next plan must change.");
  }
  if (approved && !input.readable) {
    throw new Error(
      `No readable plan is recorded for ${input.id}; reject it (with feedback) to plan again.`,
    );
  }
  return {
    from: "plan_review",
    to: "ready",
    fields: {
      workgraph_plan_approved: approved,
      workgraph_plan_feedback: approved ? "" : feedback,
    },
    event: approved ? "plan-approved" : "plan-rejected",
  } as const;
}
