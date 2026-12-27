"use client";

const FEEDBACK_SUBMITTED_EVENT = "wallie:artifact-feedback-submitted";

export type ArtifactFeedbackSubmissionNotice = {
  sessionId: string;
  artifactId: string;
  batchId: string;
};

/** An accepted receipt invalidates only the reviewed artifact in this tab. */
export function publishArtifactFeedbackSubmission(notice: ArtifactFeedbackSubmissionNotice) {
  window.dispatchEvent(new CustomEvent(FEEDBACK_SUBMITTED_EVENT, { detail: notice }));
}

/** Refetch verified coverage; this notice never declares a thread submitted. */
export function subscribeArtifactFeedbackSubmissions(
  scope: Pick<ArtifactFeedbackSubmissionNotice, "sessionId" | "artifactId">,
  onAccepted: (notice: ArtifactFeedbackSubmissionNotice) => void,
): () => void {
  const receive = (event: Event) => {
    const notice = (event as CustomEvent<ArtifactFeedbackSubmissionNotice>).detail;
    if (notice.sessionId === scope.sessionId && notice.artifactId === scope.artifactId)
      onAccepted(notice);
  };
  window.addEventListener(FEEDBACK_SUBMITTED_EVENT, receive);
  return () => window.removeEventListener(FEEDBACK_SUBMITTED_EVENT, receive);
}
