(() => {
  /**
   * Pair messages into question/answer rounds.
   *
   * A round starts at a question. Replies that arrive before any question form
   * their own round so the gap is reported instead of silently dropped.
   *
   * Sources that mark intermediate notes (`progress: true`) keep them on the
   * round as `progress`, so a card can show the real reply and still reveal how
   * the assistant got there. Sources that do not mark anything are unchanged:
   * every reply stays a visible answer.
   */
  function turns(events) {
    const result = []; let current = null
    for (const event of events) {
      if (event.kind !== 'message' || event.noise || event.synthetic || !['user','assistant'].includes(event.role)) continue
      if (event.role === 'user') {
        current = { id: event.id, at: event.at, question: event.text, questionRaw: event.raw, answers: [], progress: [] }; result.push(current)
      } else {
        if (!current) { current = { id: event.id, at: event.at, question: null, answers: [], progress: [] }; result.push(current) }
        if (event.progress === true) current.progress.push(event)
        else current.answers.push(event)
      }
    }
    return result
  }
  window.questionTimeline = turns
})()
