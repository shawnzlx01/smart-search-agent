const DEFAULT_BOTTOM_THRESHOLD_PX = 8

export function isNearScrollBottom(viewport, thresholdPx = DEFAULT_BOTTOM_THRESHOLD_PX) {
  const scrollHeight = Number.isFinite(viewport?.scrollHeight) ? viewport.scrollHeight : 0
  const scrollTop = Number.isFinite(viewport?.scrollTop) ? viewport.scrollTop : 0
  const clientHeight = Number.isFinite(viewport?.clientHeight) ? viewport.clientHeight : 0

  return scrollHeight - scrollTop - clientHeight <= thresholdPx
}

export function resolveCommandPanelState(command, { isLatest = false, previous = null } = {}) {
  const hasUserOpenChoice = previous?.userControlledOpen === true
  const open = hasUserOpenChoice
    ? previous.open === true
    : Boolean(previous?.open || (isLatest && command?.status === 'running'))

  return {
    open,
    followOutput: previous?.followOutput !== false,
    userControlledOpen: hasUserOpenChoice,
  }
}

export function rememberCommandPanelOpen(previous, open) {
  return {
    open: Boolean(open),
    followOutput: previous?.followOutput !== false,
    userControlledOpen: true,
  }
}

export function rememberCommandOutputScroll(previous, viewport) {
  return {
    open: previous?.open === true,
    followOutput: isNearScrollBottom(viewport),
    userControlledOpen: previous?.userControlledOpen === true,
  }
}

export function resolveNarrationDockState(previous = null) {
  return {
    collapsed: previous?.collapsed === true,
  }
}

export function rememberNarrationDockCollapsed(previous, collapsed) {
  return {
    collapsed: Boolean(collapsed),
  }
}
