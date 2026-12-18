import { getLocale, localized, t } from './i18n'
import { MAX_MEMORY_CHARS, MAX_PENDING_MEMORIES, agentDescriptor, type AgentKind, type ChannelProfileBlocker, type MemoryOrigin, type PullRequestBlocker, type PullRequestEligibility, type PullRequestFailure, type PullRequestHostKind, type PullRequestProblem, type SourceFailure, type SourceProblem, type TaskStatus } from '@antumi/protocol'

export const STATUS_LABEL: Record<TaskStatus, string> = localized(() => ({
  pending: t('labels.pending'),
  running: t('TaskActivity.running'),
  review: t('SquadWorkPanel.awaitingReview'),
  done: t('ChatTodos.completed'),
  abandoned: t('ChatRequestCards.cancelled')
}))

export const STATUS_HINT: Record<TaskStatus, string> = localized(() => ({
  pending: t('labels.notAssignedToAgentYet'),
  running: t('labels.agentIsExecuting'),
  review: t('labels.agentFinishedReviewTheResultThenAcceptRequest'),
  done: t('labels.resultAcceptedDependentTasksCanNowRun'),
  abandoned: t('labels.cancelledCanBeReopened')
}))

export function agentLabel(kind: AgentKind): string {
  return agentDescriptor(kind, getLocale()).label
}

// Who wrote an entry of an agent's memory: the agent, the user, or the conversation that called it.
export const MEMORY_ORIGIN_LABEL: Record<MemoryOrigin, string> = localized(() => ({
  agent: t('labels.memoryOriginAgent'),
  user: t('labels.memoryOriginUser'),
  caller: t('labels.memoryOriginCaller'),
  review: t('labels.memoryOriginReview')
}))

const SOURCE_FAILURE_TEXT: Record<SourceFailure, string> = localized(() => ({
  'not-configured': t('labels.notConfiguredOrNotSignedIn'),
  'invalid-settings': t('labels.invalidSettings'),
  'auth-failed': t('labels.authenticationFailedAccountOrTokenIsInvalidOr'),
  forbidden: t('labels.noPermissionToAccessTheseIssues'),
  'bad-query': t('labels.invalidFilterQuery'),
  'not-found': t('labels.issueNotFoundItMayBeDeletedOr'),
  'request-failed': t('labels.cannotConnect'),
  'response-too-large': t('labels.responseIsTooLargeAndWasRejected'),
  'login-cancelled': t('labels.signInCancelled'),
  'login-timeout': t('labels.signInEndedAfterWaitingTooLong')
}))

// The tracker's own words say which part is wrong, or what the network did.
const SOURCE_FAILURES_WITH_DETAIL: readonly SourceFailure[] = ['invalid-settings', 'bad-query', 'request-failed']

export function sourceProblemText(problem: SourceProblem): string {
  const text = SOURCE_FAILURE_TEXT[problem.code]
  return SOURCE_FAILURES_WITH_DETAIL.includes(problem.code) ? `${text}（${problem.message}）` : text
}

const PULL_REQUEST_FAILURE_TEXT: Record<PullRequestFailure, string> = localized(() => ({
  'auth-failed': t('PullRequest.problem.authFailed'),
  forbidden: t('PullRequest.problem.forbidden'),
  'not-found': t('PullRequest.problem.notFound'),
  'rate-limited': t('PullRequest.problem.rateLimited'),
  'request-failed': t('PullRequest.problem.requestFailed')
}))

const GITLAB_FAILURE_TEXT: Record<PullRequestFailure, string> = localized(() => ({
  'auth-failed': t('PullRequest.problem.authFailedGitlab'),
  forbidden: t('PullRequest.problem.forbiddenGitlab'),
  'not-found': t('PullRequest.problem.notFoundGitlab'),
  'rate-limited': t('PullRequest.problem.rateLimitedGitlab'),
  'request-failed': t('PullRequest.problem.requestFailedGitlab')
}))

const CNB_FAILURE_TEXT: Record<PullRequestFailure, string> = localized(() => ({
  'auth-failed': t('PullRequest.problem.authFailedCnb'),
  forbidden: t('PullRequest.problem.forbiddenCnb'),
  'not-found': t('PullRequest.problem.notFoundCnb'),
  'rate-limited': t('PullRequest.problem.rateLimitedCnb'),
  'request-failed': t('PullRequest.problem.requestFailedCnb')
}))

// The host's own words say what it refused; what the network did stands on its own.
export function pullRequestProblemText(problem: PullRequestProblem, host?: PullRequestHostKind): string {
  const text = (host === 'cnb' ? CNB_FAILURE_TEXT : host === 'gitlab' ? GITLAB_FAILURE_TEXT : PULL_REQUEST_FAILURE_TEXT)[problem.code]
  return problem.code === 'forbidden' || problem.code === 'request-failed' ? `${text}（${problem.message}）` : text
}

const PULL_REQUEST_BLOCKER_TEXT: Record<Exclude<PullRequestBlocker, 'base-missing'>, string> = localized(() => ({
  'not-github': t('PullRequest.blocker.notGithub'),
  'detached-head': t('PullRequest.blocker.detachedHead'),
  auth: t('PullRequest.blocker.auth'),
  'head-is-default': t('PullRequest.blocker.headIsDefault'),
  'existing-pr': t('PullRequest.blocker.existingPr'),
  dirty: t('PullRequest.blocker.dirty'),
  'no-commits': t('PullRequest.blocker.noCommits')
}))

// Why the branch cannot have a pull request opened, or what is done instead: a start branch
// missing from the remote names the default branch taken in its place. gitlab: core opens merge
// requests on GitLab too (pull-requests-gitlab), so "not on GitHub" is not the whole of it.
export function pullRequestBlockerText(eligibility: Pick<PullRequestEligibility, 'blocker' | 'base' | 'baseFallback'> & Partial<Pick<PullRequestEligibility, 'repo'>>, { gitlab = false, cnb = false }: { gitlab?: boolean; cnb?: boolean } = {}): string {
  if (eligibility.blocker === null) return ''
  if (eligibility.blocker === 'base-missing') return t('PullRequest.blocker.baseMissing', { base: eligibility.base ?? '', fallback: eligibility.baseFallback ?? '' })
  const onGitLab = eligibility.repo?.host === 'gitlab'
  if (eligibility.blocker === 'not-github' && cnb) return t('PullRequest.blocker.notHostedCnb')
  if (eligibility.blocker === 'auth' && eligibility.repo?.host === 'cnb') return t('PullRequest.blocker.authCnb')
  if (eligibility.blocker === 'not-github' && gitlab) return t('PullRequest.blocker.notHosted')
  if (eligibility.blocker === 'auth' && onGitLab) return t('PullRequest.blocker.authGitlab')
  if (eligibility.blocker === 'existing-pr' && onGitLab) return t('PullRequest.blocker.existingMr')
  return PULL_REQUEST_BLOCKER_TEXT[eligibility.blocker]
}

const REASON_TEXT: Record<string, string> = localized(() => ({
  'markdown-url-invalid': t('AgentMarkdown.urlInvalid'),
  'markdown-url-not-file': t('AgentMarkdown.urlNotFile'),
  'markdown-url-too-large': t('AgentMarkdown.tooLarge'),
  'markdown-url-not-text': t('AgentMarkdown.urlNotText'),
  'markdown-folder-invalid': t('AgentMarkdown.folderInvalid'),
  'markdown-folder-rate-limited': t('AgentMarkdown.folderRateLimited'),
  'markdown-folder-not-found': t('AgentMarkdown.folderNotFound'),
  'chat-catalog-empty': t('labels.chatCatalogEmpty'),
  'dsh-catalog-empty': t('labels.dshCatalogEmpty'),
  'dsh-catalog-no-api-key': t('labels.dshCatalogNoApiKey'),
  'dsh-cli-missing': t('Readiness.missing'),
  'dsh-standalone-cli-required': t('environmentText.standaloneCliRequired'),
  'dsh-version-probe-failed': t('Readiness.probe-failed'),
  'dsh-pnpm-store-mismatch': t('labels.dshPnpmStoreMismatch'),
  'dsh-runtime-install-failed': t('labels.dshRuntimeInstallFailed'),
  'dsh-runtime-missing': t('labels.dshRuntimeMissing'),
  'squad-read-only-unsupported': t('squad.readOnlyUnsupported'),
  'agent-read-only-unsupported': t('labels.agentReadOnlyUnsupported'),
  'squad-leader-read-only': t('squad.leaderReadOnly'),
  'squad-developer-required': t('squad.developerRequired'),
  'squad-member-duplicate': t('squad.memberDuplicate'),
  'squad-busy': t('labels.squadIsDevelopingStopItOrWaitUntil'),
  'squad-archived': t('labels.squadIsArchivedRestoreItOrChooseAnother'),
  'squad-managed': t('labels.memberExecutionIsCoordinatedByTheSquadUse'),
  'squad-not-leader': t('labels.onlyTheLeaderExecutingThisTaskCanAssign'),
  'squad-run-not-found': t('labels.noSquadRunToResumeStartSquadDevelopment'),
  'squad-work-unfinished': t('labels.handleUnfinishedOrFailedWorkFirst'),
  'squad-member-invalid': t('labels.thisMemberCannotTakeThisAssignment'),
  'squad-plan-unsupported': t('SquadLaunchDialog.leaderPlanUnsupported'),
  'squad-schedule-unsupported': t('labels.schedulingSquadTasksIsNotSupportedYet'),
  'read-only-workspace': t('labels.thisMemberCanOnlyReadTheWorkspaceAssign'),

  ...Object.fromEntries(Object.entries(SOURCE_FAILURE_TEXT).map(([code, text]) => [`source-${code}`, text])),
  ...Object.fromEntries(Object.entries(PULL_REQUEST_FAILURE_TEXT).map(([code, text]) => [`pull-request-${code}`, text])),
  ...Object.fromEntries(Object.entries(PULL_REQUEST_BLOCKER_TEXT).map(([code, text]) => [`pull-request-${code}`, text])),
  'pull-request-draft-unsupported': t('PullRequest.draftUnsupportedCnb'),
  'pull-request-not-github': t('PullRequest.blocker.notHosted'),
  'pull-request-base-missing': t('PullRequest.blocker.baseMissingShort'),
  'pull-requests-unavailable': t('PullRequest.unavailable'),
  'source-already-imported': t('labels.thisIssueHasAlreadyBeenImportedAsA'),
  'attachment-not-text': t('DiscussionAttachments.invalidText'),
  'attachment-not-image': t('labels.onlyPngJpegGifAndWebpImagesAre'),
  'attachment-too-many-pixels': t('labels.imageDimensionsExceed40MillionPixelsOr16384'),
  'attachment-too-large': t('labels.imageExceeds10mb'),
  'attachment-not-found': t('labels.imageFileNoLongerExists'),
  'attachment-busy': t('labels.tooManySimultaneousImageUploadsTryAgainShortly'),
  'too-many-images': t('labels.upTo20ImagesPerTask'),
  'source-invalid-key': t('labels.invalidIssueKey'),
  'source-unknown': t('labels.taskSourceNotFound'),
  'source-none': t('labels.thisTaskWasNotImportedFromASource'),
  'source-login-in-progress': t('labels.aSignInIsAlreadyInProgressFor'),
  'source-login-not-found': t('labels.signInHasEnded'),
  'source-login-stale': t('labels.thisQuestionHasExpiredSignInAgain'),
  'invalid-transition': t('labels.thisMoveIsUnavailableInTheCurrentState'),
  'not-pending': t('labels.onlyPendingTasksCanStartPreviouslyExecutedTasks'),
  'not-done': t('labels.onlyTasksAwaitingReviewOrCompletedTasksCan'),
  'missing-repo': t('labels.addAProjectFirst'),
  'missing-agent': t('labels.chooseAnAgentFirst'),
  'missing-dependencies': t('TaskDetail.autoRunNeedsDependencies'),
  'agent-unattended-unsupported': t('TaskDetail.autoRunUnsupportedAgent'),
  'auto-run-cancelled': t('TaskDetail.autoRunCancelled'),
  'repo-not-found': t('labels.projectPathDoesNotExist'),
  'repo-path-not-absolute': t('labels.projectPathMustBeAbsoluteIsSupported'),
  'repo-not-git': t('labels.everyDirectoryMustBeAGitRepositoryWhen'),
  'repo-duplicate': t('labels.twoProjectPathsPointToTheSameGit'),
  'task-running': t('labels.cannotChangeProjectsWhileExecuting'),
  'task-abandoned': t('labels.reopenTheCancelledTaskBeforeChangingProjects'),
  'primary-fixed': t('labels.thePrimaryProjectIsFixedAfterChatStarts'),
  'branch-exists': t('labels.theTaskBranchAlreadyExistsItsStartingPoint'),
  'primary-reference': t('labels.thePrimaryProjectCannotBeAReference'),
  'worktree-exists': t('labels.thisProjectAlreadyHasAWorktree'),
  'repo-reference': t('labels.aReferenceProjectHasNoStartingPoint'),
  'task-active': t('labels.taskIsNotCompletedOrCancelled'),
  'conversation-open': t('labels.conversationInUseArchiveOrDeleteBeforeCleaning'),
  'delegation-open': t('labels.delegationOpen'),
  'delegation-running': t('labels.delegationRunning'),
  'delegation-dirty': t('labels.delegationDirty'),
  'delegation-worktree-unavailable': t('labels.delegationWorktreeUnavailable'),
  'worktree-root-unsupported': t('labels.worktreeRootUnsupported'),
  'worktree-root-unavailable': t('labels.worktreeRootUnavailable'),
  'agent-call-writing': t('labels.memberIsEditingHere'),
  'agent-call-resume-worktree': t('labels.worktreeCallNotResumable'),
  'agent-call-redirect-not-running': t('labels.redirectNotRunning'),
  'agent-call-redirect-read-only': t('labels.redirectReadOnly'),
  'agent-call-redirect-parent-gone': t('labels.redirectParentGone'),
  'worktree-not-git': t('labels.eachProjectMustBeAGitRepositoryTo'),
  'worktree-locked': t('labels.lockedWithGitWorktreeLock'),
  'worktree-unreadable': t('labels.cannotReadItsGitStatus'),
  'worktree-dirty': t('labels.hasUncommittedChanges'),
  'worktree-alone': t('labels.hasCommitsNotReachableFromAnotherReference'),
  'worktree-not-found': t('labels.worktreeNotFoundItMayHaveBeenDeleted'),
  'worktree-in-use': t('labels.agentIsWorkingInThisDirectory'),
  'uncommitted-changes': t('labels.commitOrStashUncommittedChangesFirst'),
  'git-protected': t('GitPage.protected'),
  'git-in-progress': t('GitPage.operationInProgress'),
  'git-read-only': t('GitPage.readOnlyReason'),
  'git-task-branch': t('GitPage.keepTaskBranch'),
  'git-branch-changed': t('GitPage.branchChanged'),
  'branch-elsewhere': t('labels.thisBranchIsCheckedOutInAnotherWorktree'),
  'branch-not-found': t('labels.branchNotFound'),
  'branch-switch-failed': t('labels.failedToSwitchBranch'),
  'invalid-branch-name': t('labels.invalidBranchName'),
  'invalid-tag-name': t('labels.invalidTagName'),
  'branch-name-taken': t('labels.aBranchWithThisNameAlreadyExists'),
  'git-no-changes': t('ConversationBranches.noChangesToCommit'),
  'git-no-branch': t('labels.noLocalBranchIsCheckedOutSwitchTo'),
  'git-no-remote': t('labels.currentBranchHasNoUpstreamAndProjectHas'),
  'git-update-diverged': t('labels.branchDivergedSwitchToUpdate'),
  'invalid-start': t('labels.startingPointMustBeABranch'),
  'start-not-found': t('labels.selectedStartingBranchNotFoundChooseAnotherIn'),
  blocked: t('labels.dependenciesAreNotCompletedAndAcceptedYet'),
  'dependency-cycle': t('labels.dependencyCyclesAreNotAllowed'),
  'worktree-failed': t('labels.failedToCreateGitWorktree'),
  'daemon-unavailable': t('labels.terminalDaemonIsNotRunningPnpmDevDaemon'),
  'port-process-changed': t('labels.serviceStoppedOrPortOwnershipChangedRefreshAnd'),
  'port-process-protected': t('PortsPanel.thisIsAnAgentProcessAndCannotBe'),
  'command-not-found': t('labels.agentCommandClaudeOrCodexNotFoundInstall'),
  'command-needs-shell': t('labels.thisWindowsCommandRequiresCmdAntumiStartsAgents'),
  'opencode-upgrade-required': t('labels.openCodeUpgradeRequired'),
  'run-in-progress': t('labels.taskIsStartingPleaseWait'),
  'task-not-found': t('labels.taskNotFound'),
  'session-not-found': t('ChatDelivery.agentGone'),
  'delegation-delivery-state-changed': t('DelegationDelivery.stateChanged'),
  'chat-process-running': t('ChatDelivery.alreadyRunning'),
  'conversation-not-found': t('labels.conversationNotFound'),
  'conversation-running': t('labels.thisConversationSAgentIsStartingTryAgain'),
  'conversation-preparing': t('labels.theIssueIsStillBeingFetched'),
  'investigation-interrupted': t('labels.theIssueFetchWasCutOff'),
  'agent-capacity': t('labels.agentConcurrencyLimitReachedWaitForOtherConversations'),
  'channel-managed': t('labels.channelManaged'),
  'profile-for-channels': t('labels.profileForChannels'),
  'profile-not-for-channels': t('labels.profileNotForChannels'),
  'profile-has-channels': t('labels.profileHasChannels'),
  'agent-no-lockdown': t('labels.agentNoLockdown'),
  'channels-unavailable': t('labels.channelsUnavailable'),
  'channel-not-found': t('labels.channelNotFound'),
  'conversation-same-agent': t('labels.chooseAnotherAgentForHandoff'),
  'invalid-workspace': t('labels.projectMustBeAnExistingAbsoluteDirectory'),
  'too-many-projects': t('labels.upTo10ProjectsPerConversation'),
  'duplicate-project': t('labels.theSameProjectDirectoryCannotBeSelectedTwice'),
  'skills-unavailable': t('labels.thisCoreHasNoSkillsLibrary'),
  'coding-rules-unsupported': t('labels.codingRulesUnsupported'),
  'coding-rule-not-found': t('labels.codingRuleNotFound'),
  'coding-rule-project-required': t('labels.codingRuleProjectRequired'),
  'coding-rule-native-not-found': t('labels.codingRuleNativeNotFound'),
  'coding-rule-native-too-large': t('labels.codingRuleNativeTooLarge'),
  'skills-invalid-url': t('labels.onlyHttpsGitRepositoryUrlsAreAccepted'),
  'skills-invalid-folder': t('SkillsSettingsSection.invalidFolder'),
  'skills-folder-unreadable': t('SkillsSettingsSection.folderUnreadable'),
  'skills-already-installed': t('labels.thisRepositoryIsAlreadyInstalled'),
  'cc-switch-not-found': t('CcSwitchImport.notFound'),
  'cc-switch-read-failed': t('CcSwitchImport.readFailed'),
  'cc-switch-preview-expired': t('CcSwitchImport.expired'),
  'cc-switch-selection-invalid': t('CcSwitchImport.invalidSelection'),
  'skills-none-found': t('labels.noUsableSkillsFoundSkillsNameSkillMd'),
  'skills-search-failed': t('labels.skillMarketSearchFailed'),
  'skills-unknown': t('labels.skillRepositoryNotFound'),
  'skills-plugin-owned': t('labels.skillsFromPlugin'),
  'skills-nothing-to-rollback': t('labels.noVersionToRollBackTo'),
  'skills-bad-commit': t('labels.commitNotFoundInRepositoryCheckForUpdates'),
  'skills-name-conflict': t('labels.twoRepositoriesContainSkillsWithTheSameName'),
  'skills-too-large': t('labels.skillFileIsTooLarge'),
  'mcp-unavailable': t('labels.thisCoreCannotManageMcpServers'),
  'mcp-unknown': t('labels.mcpServerNotFound'),
  'mcp-name-taken': t('labels.anMcpServerWithThisNameAlreadyExists'),
  'mcp-duplicate-key': t('labels.theSameKeyWasEnteredTwice'),
  'mcp-relative-cwd': t('labels.workingDirectoryMustBeAnAbsolutePath'),
  'mcp-bad-url': t('labels.addressMustStartWithHttpOrHttps'),
  'mcp-import-gone': t('labels.thisServerIsNoLongerInTheOriginal'),
  'mcp-import-unsupported': t('labels.thisServerCannotBeImported'),
  'chat-starting': t('labels.agentIsStillStartingWaitBeforeSending'),
  'chat-busy': t('labels.agentIsStillProcessingThePreviousMessage'),
  // The old gateway holds the last provider's key until it exits, so a switch waits for it.
  'provider-route-busy': t('labels.previousProviderGatewayStillRunning'),
  'chat-image-too-large': t('labels.claudeCodeAcceptsImagesUpTo5mb'),
  'chat-idle': t('labels.noTurnIsCurrentlyRunning'),
  'chat-request-gone': t('labels.thisRequestIsNoLongerAwaitingAnAnswer'),
  'browser-unavailable': t('labels.browserIsNotRunning'),
  'browser-app-closed': t('labels.theBrowserRunsInTheAntumiAppOpen'),
  'browser-app-outdated': t('labels.antumiAppAndCoreVersionsDifferUpdateThem'),
  'browser-tab-not-found': t('labels.tabHasBeenClosed'),
  'browser-not-watching': t('labels.openThisConversationSBrowserPanelFirst'),
  'browser-user-driving': t('labels.youAreControllingThisTab'),
  'browser-ref-not-found': t('labels.elementIsNoLongerOnThePage'),
  'chat-not-running': t('labels.thisConversationSAgentIsNotRunningIn'),
  'chat-session': t('labels.thisIsNotATerminalPanelShellAnd'),
  'chat-start-timeout': t('labels.agentStartupTimedOut'),
  'chat-start-cancelled': t('labels.agentStartupCancelled'),
  'chat-stop-timeout': t('labels.agentStopTimedOut'),
  'daemon-outdated': t('labels.runningDaemonIsTooOldForChatRestart'),
  'stage-not-found': t('labels.earlierChatHistoryNotFound'),
  'chat-option-invalid': t('labels.thisOptionIsUnavailableHere'),
  'chat-nothing-queued': t('labels.noQueuedMessages'),
  'chat-no-steer': t('labels.thisAgentCannotAcceptInstructionsDuringATurn'),
  'chat-no-stop': t('labels.thisAgentCannotStopBackgroundWork'),
  'chat-not-stoppable': t('labels.noLongerRunningInBackground'),
  planning: t('labels.dependenciesAreUnfinishedContinuePlanningInChatOr'),
  'plan-only': t('labels.dependenciesAreUnfinishedYouCanPlanButCannot'),
  'not-planning': t('labels.onlyReadOnlyPlansNeedSavingApprovedExecution'),
  'not-running': t('labels.onlyRunningTasksCanBeSubmittedForReview'),
  'not-chat': t('labels.thisTaskHasNoChatAndCannotBe'),
  'agent-working': t('labels.agentIsStillWorkingSubmitAfterThisTurn'),
  'check-running': t('labels.projectChecksAreRunningWaitUntilTheyFinish'),
  'check-failed': t('labels.projectChecksFailedOutputWasSentToAgent'),
  'project-config-untrusted': t('labels.commandsInProjectConfigurationHaveNotBeenApproved'),
  'project-config-changed': t('labels.projectConfigurationChangedConfirmItAgain'),
  'project-config-unavailable': t('labels.thisCoreDoesNotSupportProjectConfiguration'),
  'no-chat': t('labels.thisTaskHasNotStartedAChat'),
  abandoned: t('labels.reopenTheCancelledTaskBeforeContinuing'),
  'task-done': t('labels.completedTasksCannotBeCancelled'),
  'quick-unsupported': t('labels.thisAgentDoesNotSupportThisOperationYet'),
  'quick-failed': t('labels.agentReturnedNoResult'),
  'quick-timeout': t('labels.agentResponseTimedOut'),
  'task-cancelled': t('labels.taskHasBeenCancelled'),
  'not-cancelled': t('labels.onlyCancelledTasksCanBeReopened'),
  'task-redone': t('labels.aSuccessorTaskAlreadyContinuesThisTaskIt'),
  'task-conversation': t('labels.thisConversationBelongsToATaskContinueFrom'),
  'managed-workspace': t('labels.conversationsWithoutAProjectRunInAntumiS'),
  'worktree-conversation': t('labels.worktreeConversation'),
  'conversation-project-fixed': t('labels.conversationProjectFixed'),
  'chat-unavailable': t('labels.thisCoreDoesNotSupportChat'),
  'dependencies-unfinished': t('labels.dependenciesAreUnfinishedOnlyPlanningIsAvailable'),
  'already-scheduled': t('labels.thisTaskIsAlreadyScheduled'),
  'schedule-settled': t('labels.thisScheduleIsNoLongerWaiting'),
  'schedule-busy': t('labels.thisScheduleIsStarting'),
  'schedule-not-found': t('labels.scheduleNotFound'),
  'schedule-no-text': t('labels.onlyConversationSchedulesCarryMessages'),
  'routine-not-found': t('labels.routineNotFound'),
  'conversation-archived': t('labels.restoreRoutineConversation'),
  'discussion-not-found': t('labels.groupChatNotFound'),
  'discussion-member': t('labels.groupMembersCannotBeHandedOffToAnother'),
  'discussion-member-not-found': t('labels.memberNotFoundInGroupChat'),
  'discussion-member-busy': t('labels.theMentionedMemberIsStillAnsweringWaitUntil'),
  'discussion-not-running': t('labels.groupChatIsNotRunning'),
  'discussion-not-paused': t('labels.groupChatIsRunningPauseItOrWait'),
  'discussion-summing-up': t('labels.theChairIsWritingASummary'),
  'discussion-done': t('labels.groupChatHasAlreadyBeenSummarized'),
  'discussion-busy': t('labels.membersAreSpeakingPauseOrWaitBeforeChanging'),
  'discussion-preset-not-found': t('labels.discussionPresetNotFound'),
  'discussion-preset-name-taken': t('labels.discussionPresetNameTaken'),
  'discussion-preset-chair-invalid': t('labels.discussionPresetChairInvalid'),
  'discussion-preset-invalid': t('labels.discussionPresetInvalid'),
  'discussion-presets-unavailable': t('labels.discussionPresetsUnavailable'),
  'no-reply': t('labels.agentReturnedNoTextAnswer'),
  'fork-turn-running': t('labels.thisTurnIsUnfinishedWaitBeforeForking'),
  'chat-item-not-found': t('labels.messageNotFound'),
  'routine-paused': t('labels.routineIsPaused'),
  'previous-running': t('labels.previousRunIsUnfinishedSkippingThisRun'),
  'previous-awaiting': t('labels.previousRunAwaitsYou'),
  'profile-not-found': t('labels.profileNotFound'),
  'profile-delete-active': t('AgentProfiles.deleteActive'),
  'profile-archived': t('labels.profileArchivedForRoutine'),
  'profile-read-only': t('labels.profileReadOnly'),
  'profile-coordinator': t('labels.profileCoordinator'),
  'profile-managed': t('labels.profileManaged'),
  'routine-home-unsupported': t('labels.routineHomeUnsupported'),
  'routine-home-read-only': t('labels.routineHomeReadOnly'),
  'routine-invalid-schedule': t('labels.recurringRuleHasNoTimeSpecified'),
  'routine-no-prompt': t('labels.routineNeedsInstructionsOrAnImage'),
  'agent-lost': t('labels.agentExitedWithoutLeavingAResult'),
  'task-started': t('labels.taskHasAlreadyStarted'),
  'task-finished': t('labels.taskIsNoLongerRunning'),
  'user-continued': t('labels.youResumedThisConversationYourself'),
  'plan-answered': t('labels.planAnsweredBeforeItsTime'),
  'agent-changed': t('labels.conversationHandedOffToAnotherAgent'),
  superseded: t('labels.quotaLimitReachedAgainUsingTheLatestLimit'),
  'auto-continue-off': t('labels.autoResumeAfterQuotaResetWasDisabled'),
  'usage-limit-settled': t('labels.thisQuotaLimitEventIsAlreadySettled'),
  'usage-limit-busy': t('labels.retryingPleaseWait'),
  'usage-limit-not-found': t('labels.quotaLimitRecordNotFound'),
  'usage-limit-retry-failed': t('labels.retryCouldNotResume'),
  'invalid-proxy-url': t('labels.invalidProxyUrl'),
  'unsupported-protocol': t('labels.unsupportedProxyProtocol'),
  'agent-proxy-unavailable': t('labels.agentProxyUnavailable'),
  // An agent's memory: core's own words are written for the agent that hit the limit.
  'memory-full': t('labels.memoryFull'),
  'memory-pending-full': t('labels.memoryPendingFull', { count: MAX_PENDING_MEMORIES }),
  'memory-too-long': t('labels.memoryTooLong', { count: MAX_MEMORY_CHARS }),
  'memory-secret': t('labels.memorySecret'),
  'memory-off': t('labels.memoryOff'),
  'memory-not-found': t('labels.memoryNotFound'),
  'memory-forget-held': t('labels.memoryForgetHeld'),
  'memory-project-unreadable': t('labels.memoryProjectUnreadable')
}))

// Reasons whose message says what went wrong in the agent's own words, kept after the summary.
const REASON_WITH_DETAIL: Record<string, string> = localized(() => ({
  'markdown-url-failed': t('AgentMarkdown.urlFailed'),
  'channel-project-not-recent': t('labels.channelProjectNotRecent'),
  'channel-wecom-duplicate': t('labels.channelWecomDuplicate'),
  'channel-credential-invalid': t('labels.channelCredentialInvalid'),
  'pull-request-cut-loose-open': t('PullRequest.cutLooseOpen'),
  'skills-none-found': t('labels.noUsableSkillsFoundSkillsNameSkillMd'),
  'skills-name-conflict': t('labels.twoRepositoriesContainSkillsWithTheSameName'),
  'skills-invalid-selection': t('labels.skillSelectionInvalid'),
  'skills-update-confirmation': t('labels.skillUpdateConfirmation'),
  'worktree-root-not-absolute': t('labels.worktreeRootNotAbsolute'),
  'worktree-root-not-directory': t('labels.worktreeRootNotDirectory'),
  'worktree-root-in-home': t('labels.worktreeRootInHome'),
  'worktree-root-in-git': t('labels.worktreeRootInGit'),
  'worktree-root-unwritable': t('labels.worktreeRootUnwritable'),
  'chat-start-failed': t('labels.agentCouldNotStartInChatMode'),
  // What the agent printed, cut to a line; the rest is under 查看详情.
  'chat-catalog-exited': t('labels.chatCatalogExited'),
  'chat-catalog-failed': t('labels.chatCatalogFailed'),
  'chat-catalog-spawn-failed': t('labels.chatCatalogSpawnFailed'),
  'chat-catalog-timeout': t('labels.chatCatalogTimeout'),
  'cli-version-unreadable': t('labels.cliVersionUnreadable'),
  'chat-session-lost': t('labels.agentSOriginalSessionNoLongerExists'),
  'branch-switch-busy': t('labels.failedToSwitchBranch'),
  // Chromium's own word on it (net::ERR_NAME_NOT_RESOLVED, a certificate), which says what to fix.
  'browser-navigation-failed': t('labels.cannotOpenPage'),
  'git-commit-failed': t('labels.commitFailed'),
  // A setting refused on save names the field, as the same failure does in the inbox. A failed
  // request stays plain here: its detail is often the network's own words, not the user's to fix.
  'source-invalid-settings': SOURCE_FAILURE_TEXT['invalid-settings'],
  'source-bad-query': SOURCE_FAILURE_TEXT['bad-query'],
  'git-push-failed': t('labels.commitWasKeptLocallyButPushFailed'),
  // core's own words name the branches involved.
  'git-push-name-mismatch': t('labels.notPushed'),
  'git-push-rejected': t('labels.pushRejected'),
  'git-operation-failed': t('labels.gitOperationFailed'),
  // Which file and what is wrong with it.
  'project-config-invalid': t('labels.invalidProjectConfigurationAntumiProjectJson')
}))

export function reasonText(reason: string, fallback: string): string {
  const summary = REASON_WITH_DETAIL[reason]
  if (summary) return fallback && fallback !== reason ? `${summary}：${fallback}` : summary
  return REASON_TEXT[reason] ?? fallback
}

function clock(date: Date): string {
  return date.toLocaleTimeString(getLocale(), { hour: '2-digit', minute: '2-digit', hour12: false })
}

export function timeOfDay(ms: number): string {
  return clock(new Date(ms))
}

// "9月25日 09:28": this app's timestamps are recent enough that the year is noise.
export function dayAndTime(ms: number): string {
  const date = new Date(ms)
  if (getLocale() === 'en') return `${date.toLocaleDateString('en', { month: 'short', day: 'numeric' })} ${clock(date)}`
  return t('labels.dateAndTime', { value1: date.getMonth() + 1, value2: date.getDate(), value3: clock(date) })
}

// A day and time in a chat, with the year once it is not this one: a conversation can go on for
// longer than the rest of the app's timestamps.
export function chatDayAndTime(ms: number, now = Date.now()): string {
  const year = new Date(ms).getFullYear()
  if (getLocale() === 'en' && year !== new Date(now).getFullYear()) {
    const date = new Date(ms)
    return `${date.toLocaleDateString('en', { year: 'numeric', month: 'short', day: 'numeric' })} ${clock(date)}`
  }
  return year === new Date(now).getFullYear() ? dayAndTime(ms) : t('labels._2502', { year: year, value2: dayAndTime(ms) })
}

// A chat message's time: the time alone today, and the day too before that, so a conversation
// picked up again days later still says when each message was.
export function messageTime(ms: number, now = Date.now()): string {
  const date = new Date(ms)
  return date.toDateString() === new Date(now).toDateString() ? clock(date) : chatDayAndTime(ms, now)
}

// How long ago, in a list that only needs to say roughly: past a month the day itself reads better.
export function agoText(ms: number, now = Date.now()): string {
  const minutes = Math.floor((now - ms) / 60_000)
  if (minutes < 1) return t('conversationState.justNow')
  if (minutes < 60) return t('conversationState.minutesAgo', { minutes: minutes })
  const days = Math.round((new Date(now).setHours(0, 0, 0, 0) - new Date(ms).setHours(0, 0, 0, 0)) / 86_400_000)
  if (days === 0) return t('labels.hoursAgo', { value1: Math.floor(minutes / 60) })
  if (days === 1) return t('labels.yesterday')
  if (days < 7) return t('conversationState.daysAgo', { days: days })
  if (days < 28) return t('labels.weeksAgo', { value1: Math.floor(days / 7) })
  const date = new Date(ms)
  const day = t('SourceInboxView.monthAndDay', { value1: date.getMonth() + 1, value2: date.getDate() })
  return date.getFullYear() === new Date(now).getFullYear() ? day : t('SourceInboxView._1782', { value1: date.getFullYear(), day: day })
}

export function channelProblemText(error: string): string {
  switch (error) {
    case 'channel-delivery-timeout': return t('AgentChannels.deliveryTimeout')
    case 'channel-delivery-unconfirmed': return t('AgentChannels.deliveryUnconfirmed')
    case 'channel-delivery-refused': return t('AgentChannels.deliveryRefused')
    case 'channel-delivery-rate-limited': return t('AgentChannels.deliveryRateLimited')
    case 'channel-delivery-offline': return t('AgentChannels.deliveryOffline')
    case 'channel-delivery-no-token': return t('AgentChannels.deliveryNoToken')
    case 'channel-connector-start-failed': return t('AgentChannels.connectorStartFailed')
    case 'wecom-invalid-credentials': return t('AgentChannels.wecom-invalid-credentials')
    case 'wecom-auth-timeout': return t('AgentChannels.wecom-auth-timeout')
    case 'wecom-connection-replaced': return t('AgentChannels.wecom-connection-replaced')
    case 'wecom-access-revoked': return t('AgentChannels.wecom-access-revoked')
    case 'wecom-delivery-expired': return t('AgentChannels.wecom-delivery-expired')
    case 'wecom-stream-expired': return t('AgentChannels.wecom-stream-expired')
    case 'wecom-rate-limit': return t('AgentChannels.wecom-rate-limit')
    case 'wecom-offline': return t('AgentChannels.wecom-offline')
    case 'wecom-unconfirmed': return t('AgentChannels.wecom-unconfirmed')
    case 'wecom-invalid-delivery': return t('AgentChannels.wecom-invalid-delivery')
    case 'wecom-rejected': return t('AgentChannels.wecom-rejected')
    default: return error
  }
}

// Why an agent cannot answer on chat platforms on its agent kind (checkChannelProfile). A core that
// cannot open them has only the one reason, said as it always was.
export function channelBlockerText(blocker: ChannelProfileBlocker, openSupported: boolean): string {
  if (!openSupported) return t('ProfileEditor.unsupportedPlatformAgent')
  switch (blocker) {
    case 'agent-no-lockdown': return t('ProfileEditor.platformNoLockdown')
    case 'agent-unattended-unsupported': return t('ProfileEditor.platformUnattendedUnsupported')
  }
}
