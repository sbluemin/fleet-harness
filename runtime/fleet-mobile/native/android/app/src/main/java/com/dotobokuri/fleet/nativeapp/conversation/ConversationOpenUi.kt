package com.dotobokuri.fleet.nativeapp.conversation

import com.dotobokuri.fleet.nativeapp.openui.OpenUiTarget
import com.dotobokuri.fleet.nativeapp.openui.OpenUiText

/** An internal OpenUI open target with its id, parsed by the renderer's own grammar. */
internal sealed interface OpenUiInternalTarget {
  data class Objective(val id: String) : OpenUiInternalTarget
  data class Commodore(val id: String) : OpenUiInternalTarget
  data class Mission(val number: Int) : OpenUiInternalTarget

  companion object {
    /** HTTPS and rejected targets are not internal; the renderer opens or refuses them. */
    fun parse(raw: String): OpenUiInternalTarget? = when (val target = OpenUiText.target(raw)) {
      OpenUiTarget.Objective -> Objective(raw.substringAfter(':'))
      OpenUiTarget.Commodore -> Commodore(raw.substringAfter(':'))
      is OpenUiTarget.Mission -> Mission(target.number)
      else -> null
    }
  }
}

/**
 * Commodore conversation open port (web `useCommodoreOpenUIPort`): an objective this commodore owns
 * and a commodore in the current roster. `mission:N` has no single objective here, so it never opens.
 * [canOpen] runs during composition and must stay side-effect free; [open] re-checks at click time.
 */
internal class CommodoreOpenUiNavigator(
  private val ownsObjective: (objectiveId: String) -> Boolean,
  private val listsCommodore: (commodoreId: String) -> Boolean,
  private val openObjective: ((objectiveId: String) -> Unit)?,
  private val openCommodore: ((commodoreId: String) -> Unit)?,
) {
  fun canOpen(raw: String): Boolean = when (val target = OpenUiInternalTarget.parse(raw)) {
    is OpenUiInternalTarget.Objective -> openObjective != null && isValidObjectiveId(target.id) && ownsObjective(target.id)
    is OpenUiInternalTarget.Commodore -> openCommodore != null && listsCommodore(target.id)
    else -> false
  }

  fun open(raw: String) {
    if (!canOpen(raw)) return
    when (val target = OpenUiInternalTarget.parse(raw)) {
      is OpenUiInternalTarget.Objective -> openObjective?.invoke(target.id)
      is OpenUiInternalTarget.Commodore -> openCommodore?.invoke(target.id)
      else -> Unit
    }
  }
}

/**
 * Whether a commodore reply's OpenUI send and draft are live: a final AI reply on a verified,
 * writable conversation the person is looking at (web omits both ports on read-only records).
 */
internal fun commodoreOpenUiActionsEnabled(
  state: ConversationUiState,
  isHuman: Boolean,
  isStreaming: Boolean,
  sessionWritable: Boolean,
  visible: Boolean,
): Boolean = !isHuman && !isStreaming && sessionWritable && visible && state.canUseOpenUiActions
