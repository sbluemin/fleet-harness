package com.dotobokuri.fleet.nativeapp.commanderchat

import com.dotobokuri.fleet.nativeapp.conversation.OpenUiInternalTarget
import com.dotobokuri.fleet.nativeapp.objectives.ObjectiveItem

/**
 * Commander chat open port (web `objectiveOpenUIPort` under world-bridge): `mission:N` of this
 * objective opens its mission and this objective opens its info. Another objective and commodore
 * targets have no Android route from this screen, so they stay inert (iOS matches).
 * [canOpen] runs during composition and must stay side-effect free; [open] re-checks at click time.
 */
internal class CommanderOpenUiNavigator(
  private val objective: () -> ObjectiveItem,
  private val openMission: (missionId: String) -> Unit,
  private val openObjectiveInfo: () -> Unit,
) {
  fun canOpen(raw: String): Boolean = when (val target = OpenUiInternalTarget.parse(raw)) {
    is OpenUiInternalTarget.Mission -> target.number in 1..objective().missions.size
    is OpenUiInternalTarget.Objective -> target.id == objective().id
    else -> false
  }

  fun open(raw: String) {
    if (!canOpen(raw)) return
    val root = objective()
    when (val target = OpenUiInternalTarget.parse(raw)) {
      is OpenUiInternalTarget.Mission -> openMission(root.missions[target.number - 1].id)
      is OpenUiInternalTarget.Objective -> openObjectiveInfo()
      else -> Unit
    }
  }
}

/**
 * Whether a message's OpenUI send and draft are live (web world-bridge: only on the root group
 * conversation with actions, never inside a member ledger, only commander and commodore replies).
 */
internal fun commanderOpenUiActionsEnabled(
  state: CommanderChatUiState,
  speaker: CommanderSpeakerKind,
  isStreaming: Boolean,
): Boolean = (speaker == CommanderSpeakerKind.COMMANDER || speaker == CommanderSpeakerKind.COMMODORE) &&
  !isStreaming && state.canCompose && !state.isSending && state.activeScope == state.rootScope
