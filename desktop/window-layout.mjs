export function getPanelBounds(workArea, expanded, options = {}) {
  if (expanded && options.pageMode) return { ...workArea }
  const width = Math.max(1, Math.min(options.width ?? 560, workArea.width))
  const visibleWidth = Math.max(1, Math.min(expanded ? width : options.handleWidth ?? 48, width))
  return {
    x: workArea.x + workArea.width - visibleWidth,
    y: workArea.y,
    width,
    height: workArea.height,
  }
}

export function interpolateBounds(from, to, progress) {
  const amount = Math.max(0, Math.min(1, progress))
  const mix = (left, right) => Math.round(left + (right - left) * amount)
  return {
    x: mix(from.x, to.x),
    y: mix(from.y, to.y),
    width: mix(from.width, to.width),
    height: mix(from.height, to.height),
  }
}

export function displayForPoint(displays, point, primaryId) {
  return displays.find(display => {
    const area = display.workArea
    return point.x >= area.x && point.x < area.x + area.width
      && point.y >= area.y && point.y < area.y + area.height
  }) ?? displays.find(display => display.id === primaryId) ?? displays[0] ?? null
}
