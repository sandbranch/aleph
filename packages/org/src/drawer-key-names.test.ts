// The names a field cannot take as its drawer key (O14 of the test audit): Aleph's
// own keys and the keys Org gives a meaning. A field named after one takes its
// id in its drawer key (`status@<id>`), so a file read in Emacs never gives its
// value to Org's. The names are written here, so a name dropped from either
// list fails this test; a name added to a list may join them.

import { describe, expect, it } from 'vitest'
import { buildPropertySlugIndex, propertyDrawerKey } from './slugify.js'

const ALEPH_KEYS = [
  'ID',
  'CREATED',
  'UPDATED',
  'ALIASES',
  'ORIGIN',
  'CHANGED_BY',
  'MADE_AT',
  'GEO',
  'RADIUS',
  'QUIET',
  'ALEPH_ROLE',
  'PROPERTY',
  'TYPE',
  'MULTI',
  'REQUIRED',
  'HIDDEN',
  'TEMPLATE_DELETED',
  'VALUES',
  'SUGGEST',
  'DEFAULT',
  'SET_BY',
  'INVERSE',
  'PART_OF',
  'FROM_PARENT',
  'DATE_SHOW',
  'INVERSE_FOR',
  'PART_OF_FOR',
  'KIND',
  'QUERY',
  'FROM',
  'TO',
  'SORT',
  'GROUP',
  'FILTER',
  'FILTER_QUERY',
  'SHOW',
  'LAYOUT',
  'CARD_PICTURE',
  'NUMBERED',
  'ICON',
  'COVER',
  'TEMPLATE_TAG',
  'TEMPLATE_SOURCE',
  'COLOR',
  'EXTENDS',
  'CHILDREN',
  'TASK',
  'TASK_FIELD',
  'TASK_DONE',
  'TASK_TODO',
  'CLIPPINGS',
  'LAST_REPEAT',
  'NOTER_PAGE',
  'NOTER_DOCUMENT',
  'TRASHED',
  'TRASHED_FROM',
  'VALUE_LABEL',
]

const ORG_KEYS = [
  'ALLTAGS',
  'BLOCKED',
  'CLOCKSUM',
  'CLOCKSUM_T',
  'CLOSED',
  'DEADLINE',
  'FILE',
  'ITEM',
  'PRIORITY',
  'SCHEDULED',
  'TAGS',
  'TIMESTAMP',
  'TIMESTAMP_IA',
  'TODO',
  'ARCHIVE',
  'CATEGORY',
  'SUMMARY',
  'DESCRIPTION',
  'CUSTOM_ID',
  'LOCATION',
  'LOGGING',
  'COLUMNS',
  'VISIBILITY',
  'TABLE_EXPORT_FORMAT',
  'TABLE_EXPORT_FILE',
  'EXPORT_OPTIONS',
  'EXPORT_TEXT',
  'EXPORT_FILE_NAME',
  'EXPORT_TITLE',
  'EXPORT_AUTHOR',
  'EXPORT_DATE',
  'UNNUMBERED',
  'ORDERED',
  'NOBLOCKING',
  'COOKIE_DATA',
  'LOG_INTO_DRAWER',
  'REPEAT_TO_STATE',
  'CLOCK_MODELINE_TOTAL',
  'STYLE',
  'HTML_CONTAINER_CLASS',
  'ORG-IMAGE-ACTUAL-WIDTH',
  'EFFORT',
]

const ID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'
const keyOf = (name: string) => propertyDrawerKey(ID, name, buildPropertySlugIndex([{ id: ID, name }]))

describe('the drawer keys a field cannot take as its own', () => {
  it('give a field named after one of Aleph’s keys, in any case, the start of its id', () => {
    for (const name of ALEPH_KEYS) {
      expect(keyOf(name), name).toMatch(/@aaaaaaaa$/)
      expect(keyOf(name.toLowerCase()), name).toMatch(/@aaaaaaaa$/)
    }
  })

  it('give a field named after one of Org’s keys, in any case, the start of its id', () => {
    for (const name of ORG_KEYS) {
      expect(keyOf(name), name).toMatch(/@aaaaaaaa$/)
      expect(keyOf(name.toLowerCase()), name).toMatch(/@aaaaaaaa$/)
    }
  })

  it('leave a field named otherwise as its plain slug', () => {
    expect(keyOf('Country')).toBe('country')
    expect(keyOf('Phase')).toBe('phase')
  })
})
