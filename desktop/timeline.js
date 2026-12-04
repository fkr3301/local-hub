(() => {
  function turns(events) {
    const result = []; let current = null
    for (const event of events) {
      if (event.kind !== 'message' || event.noise || event.synthetic || !['user','assistant'].includes(event.role)) continue
      if (event.role === 'user') {
        current = { id: event.id, at: event.at, question: event.text, questionRaw: event.raw, answers: [] }; result.push(current)
      } else {
        if (!current) { current = { id: event.id, at: event.at, question: null, answers: [] }; result.push(current) }
        current.answers.push(event)
      }
    }
    return result
  }
  window.questionTimeline = turns
})()
