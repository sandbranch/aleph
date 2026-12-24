// The text field's five renders (docs/design-system.md, D136): a box with the
// input inside for a search field, the bare input for a field with no box of
// its own, the word, and the boxed field with and without its modifiers. The
// ref always reaches the input; `className` lands on the input and
// `boxClassName` on the box a search field draws.

import { createRef } from 'react'
import { describe, expect, it } from 'vitest'
import { useState } from 'react'
import { fireEvent, render, screen } from '@testing-library/react'
import { TextArea, TextInput } from './TextInput.js'
import { present } from '@aleph/shared'

describe('TextInput', () => {
  it('a field is one input with the field classes', () => {
    const { container } = render(<TextInput className="mine" placeholder="Name" />)
    const input = present(container.querySelector('input'))
    expect(container.children).toHaveLength(1)
    expect(input.className).toBe('input mine')
    expect(input.placeholder).toBe('Name')
  })

  it('size, dense and floating add their modifiers to a field', () => {
    const { container } = render(<TextInput size="large" dense floating />)
    expect(present(container.querySelector('input')).className).toBe('input input--large input--dense input--floating')
  })

  it('a search field is a box holding the magnifier and the input', () => {
    const { container } = render(
      <TextInput search size="large" floating boxClassName="place" className="mine" aria-label="Find" />,
    )
    const box = container.firstElementChild as HTMLElement
    expect(box.tagName).toBe('SPAN')
    expect(box.className).toBe('input-box input--large input--floating place')
    expect([...box.children].map((el) => el.tagName.toLowerCase())).toEqual(['svg', 'input'])
    expect(present(box.querySelector('svg')).getAttribute('class')).toContain('input-box-icon')
    const input = present(box.querySelector('input'))
    expect(input.className).toBe('input-box-control mine')
    expect(input.type).toBe('search')
    expect(input.getAttribute('aria-label')).toBe('Find')
  })

  it('a search field keeps the type a caller names', () => {
    const { container } = render(<TextInput search type="text" />)
    expect(present(container.querySelector('input')).type).toBe('text')
  })

  it('a bare field draws no box', () => {
    const { container } = render(<TextInput look="bare" className="global-search-input" />)
    expect(container.children).toHaveLength(1)
    expect(present(container.querySelector('input')).className).toBe('input--bare global-search-input')
  })

  it('an inline field is typed inside a row\'s text', () => {
    const { container } = render(<TextInput look="inline" className="block-tag-input" />)
    expect(container.children).toHaveLength(1)
    expect(present(container.querySelector('input')).className).toBe('input--inline block-tag-input')
  })

  it('a word is the in-place value', () => {
    const { container } = render(<TextInput look="word" className="settings-row-input" />)
    expect(present(container.querySelector('input')).className).toBe('input--word settings-row-input')
  })

  it('the ref is the input in every look', () => {
    for (const props of [{}, { search: true }, { look: 'bare' as const }, { look: 'inline' as const }, { look: 'word' as const }]) {
      const ref = createRef<HTMLInputElement>()
      const { container, unmount } = render(<TextInput ref={ref} {...props} />)
      expect(ref.current).toBe(container.querySelector('input'))
      unmount()
    }
  })

  it('className lands on the input and boxClassName on the box', () => {
    const { container } = render(<TextInput search boxClassName="the-box" className="the-input" />)
    expect(container.querySelector('.the-box > input.the-input')).not.toBeNull()
    expect(container.querySelector('input.the-box')).toBeNull()
  })

  describe('clearable', () => {
    function Held({ initial, look, search, onChange }: { initial: string; look?: 'bare'; search?: boolean; onChange?: (v: string) => void }) {
      const [value, setValue] = useState(initial)
      return (
        <div data-testid="row">
          <TextInput
            clearable
            look={look ?? 'field'}
            search={search ?? false}
            aria-label="Find"
            value={value}
            onChange={(e) => {
              setValue(e.target.value)
              onChange?.(e.target.value)
            }}
          />
        </div>
      )
    }

    it('draws no clear while the field is empty, one while it holds text', () => {
      render(<Held initial="" search />)
      expect(screen.queryByRole('button', { name: 'Clear' })).toBeNull()
      fireEvent.change(screen.getByLabelText('Find'), { target: { value: 'ab' } })
      expect(screen.getByRole('button', { name: 'Clear' })).not.toBeNull()
      fireEvent.change(screen.getByLabelText('Find'), { target: { value: '' } })
      expect(screen.queryByRole('button', { name: 'Clear' })).toBeNull()
    })

    it('clicking it runs the field\'s own change with an empty string and leaves the caret in the field', () => {
      const seen: string[] = []
      render(<Held initial="porto" search onChange={(v) => seen.push(v)} />)
      const input = screen.getByLabelText<HTMLInputElement>('Find')
      expect(document.activeElement).not.toBe(input)
      fireEvent.click(screen.getByRole('button', { name: 'Clear' }))
      expect(seen).toEqual([''])
      expect(input.value).toBe('')
      expect(document.activeElement).toBe(input)
      expect(screen.queryByRole('button', { name: 'Clear' })).toBeNull()
    })

    it('takes no Tab stop and keeps the field\'s focus on mousedown', () => {
      render(<Held initial="porto" search />)
      const button = screen.getByRole('button', { name: 'Clear' })
      expect(button.getAttribute('tabindex')).toBe('-1')
      // mousedown's default (moving focus to the button) is prevented
      expect(fireEvent.mouseDown(button)).toBe(false)
    })

    it('sits in the box after the input, as a round small ghost button', () => {
      const { container } = render(<Held initial="porto" search />)
      const box = present(container.querySelector('.input-box'))
      expect([...box.children].map((el) => el.tagName.toLowerCase())).toEqual(['svg', 'input', 'button'])
      const button = present(box.querySelector('button'))
      expect(button.className).toContain('btn--ghost')
      expect(button.className).toContain('btn--small')
      expect(button.className).toContain('btn--round')
      expect(button.className).toContain('input-clear')
    })

    it('a bare field puts the clear beside the input in its container', () => {
      const { getByTestId } = render(<Held initial="porto" look="bare" />)
      expect([...getByTestId('row').children].map((el) => el.tagName.toLowerCase())).toEqual(['input', 'button'])
    })

    it('a boxed field that is no search field is drawn as the box with no magnifier', () => {
      const { container } = render(<Held initial="porto" />)
      const box = present(container.querySelector('.input-box'))
      expect([...box.children].map((el) => el.tagName.toLowerCase())).toEqual(['input', 'button'])
      expect(present(box.querySelector('input')).className).toBe('input-box-control')
    })

    it('keeps the ref on the input', () => {
      const ref = createRef<HTMLInputElement>()
      const { container } = render(<TextInput ref={ref} clearable search value="x" onChange={() => {}} />)
      expect(ref.current).toBe(container.querySelector('input'))
    })

    it('a field without the prop never draws one', () => {
      render(<TextInput search value="porto" onChange={() => {}} aria-label="Find" />)
      expect(screen.queryByRole('button')).toBeNull()
    })
  })
})

describe('TextArea', () => {
  it('is the boxed field in several lines: a textarea with the field’s classes and its lines, the ref on it', () => {
    const ref = createRef<HTMLTextAreaElement>()
    const { container } = render(<TextArea ref={ref} lines={4} className="caller" aria-label="Words" value="" onChange={() => {}} />)
    const area = present(container.querySelector('textarea'))
    expect(area.className).toBe('input input--lines caller')
    expect(area.rows).toBe(4)
    expect(ref.current).toBe(area)
  })
})
