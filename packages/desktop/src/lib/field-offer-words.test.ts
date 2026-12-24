// The words of an empty property's mark (backlog #1784): the names listed
// as docs/voice-and-words.md lists them in a line.

import { describe, expect, it } from 'vitest'
import { choosesWords, everyNodeWords, fillsWords } from './field-offer-words.js'

describe('the words of an empty property’s mark', () => {
  it('names one node, two with "and", three with a comma, and past three two and a count', () => {
    expect(fillsWords('Project', ['Meridian'])).toBe('Fill Project with Meridian, linked in this node’s text')
    expect(fillsWords('Attendees', ['Vera', 'Otto'])).toBe('Fill Attendees with Vera and Otto, linked in this node’s text')
    expect(fillsWords('Attendees', ['Vera', 'Otto', 'Ines'])).toBe('Fill Attendees with Vera, Otto and Ines, linked in this node’s text')
    expect(fillsWords('Attendees', ['Vera', 'Otto', 'Ines', 'Luz', 'Tom'])).toBe('Fill Attendees with Vera, Otto and 3 more, linked in this node’s text')
  })

  it('ends the picker’s hover with an ellipsis, since the click asks before it writes', () => {
    expect(choosesWords('Organizer', ['Vera', 'Otto'])).toBe('Choose Organizer from Vera and Otto, linked in this node’s text…')
  })

  it('names the first row by the count of nodes it takes', () => {
    expect(everyNodeWords(['Vera', 'Otto'])).toBe('Both: Vera and Otto')
    expect(everyNodeWords(['Vera', 'Otto', 'Ines'])).toBe('All 3: Vera, Otto and Ines')
  })

  it('cuts a name past 24 characters', () => {
    expect(fillsWords('Project', ['A name of thirty characters ok'])).toBe('Fill Project with A name of thirty charact…, linked in this node’s text')
  })
})
