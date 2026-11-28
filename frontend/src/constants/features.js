// Optional screens.
// The Atlassian Jira Cloud screens (Milestone 9, first edition) are hidden: BugSnap AI now
// sends bugs to FlowPilot (FDETracker). The Jira code and its tests are kept; build the
// dashboard with VITE_ENABLE_JIRA=true to show the Jira screens again.
export const JIRA_ENABLED = import.meta.env.VITE_ENABLE_JIRA === 'true';
