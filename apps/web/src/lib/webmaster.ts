/**
 * The webmaster: a chat that changes a hosted site through the site's own MCP server.
 *
 * Runs on the app Worker; no shell, no build. The model writes drafts with the site's own
 * tools; every turn — the first build included — holds what it wrote as one change for the
 * owner's approval, and only the owner's approval publishes it. Undo lives with that change.
 * Publishing, deleting, scheduling and schema changes are never offered to the model.
 */
export { mcp } from "./site-mcp";
export { WEBMASTER_TOOLS } from "./webmaster-prompts";
export type { Card, StoredMessage } from "./webmaster-prompts";
export { answerIfUnanswered, askOwner, openConversation, readMessages, siteIsWorking, turnStillRunning, WORKING_CEILING_MS, workingWindowMs } from "./webmaster-messages";
export { confirmation, isPageEdit, mergeBlocks, partitionSections, validateSectionGroup } from "./webmaster-blocks";
export { afterSilentRound, finishTurn, resolvePhotosBestEffort, setProgress } from "./webmaster-loop";
export { collectChatTurn, pendingChatTurn, recordWorkingCopy, resumeProposalReviewRecord, REVIEW_RECORD_DELAY_S, REVIEW_RECORD_MAX_ATTEMPTS, runChatTurn, saveOwnerMessage, webmasterTurn } from "./webmaster-turn";
export type { ChatFollowUp } from "./webmaster-turn";
export { firstBuildCodeInstructions, firstBuildTurn } from "./webmaster-first-build";
