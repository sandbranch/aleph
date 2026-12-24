import { describe, expect, it } from 'vitest'
import { checkAppChannelArguments, checkRegistryArguments, isCommitId, registryChecks } from './ipc-arguments.js'

const COMMIT = 'a'.repeat(40)
const refused = (channel: string, ...args: unknown[]) => checkAppChannelArguments(channel, args)

describe('a workspace folder', () => {
  for (const channel of ['aleph:open_workspace_dir', 'aleph:create_workspace']) {
    it(`${channel} takes a full path and refuses the rest`, () => {
      expect(refused(channel, '/Users/ana/Documents/notes')).toBeNull()
      expect(refused(channel, 'C:\\Users\\ana\\notes')).toBeNull()
      expect(refused(channel, 'D:/notes')).toBeNull()
      expect(refused(channel, '\\\\server\\share\\notes')).toBeNull()
      expect(refused(channel, 'notes')).toMatch(/full path/)
      expect(refused(channel, '../notes')).toMatch(/full path/)
      expect(refused(channel, '/notes\0/x')).toMatch(/cannot hold/)
      expect(refused(channel, '')).not.toBeNull()
      expect(refused(channel, 7)).not.toBeNull()
      expect(refused(channel)).not.toBeNull()
    })
  }
})

describe('an attachment path', () => {
  for (const channel of ['aleph:open_asset', 'aleph:reveal_asset']) {
    it(`${channel} takes a path under assets/`, () => {
      expect(refused(channel, 'assets/photo.png')).toBeNull()
      expect(refused(channel, 'assets/sub/photo (2).png')).toBeNull()
      expect(refused(channel, '/etc/passwd')).toMatch(/full path/)
      expect(refused(channel, 'notes/photo.png')).toMatch(/outside assets/)
      expect(refused(channel, 'assets/../home.org')).toMatch(/steps out/)
      expect(refused(channel, 'assets/a\0.png')).toMatch(/cannot hold/)
      expect(refused(channel, null)).not.toBeNull()
    })
  }

  it('aleph:rename_asset also needs a new name', () => {
    expect(refused('aleph:rename_asset', 'assets/a.png', 'b.png')).toBeNull()
    expect(refused('aleph:rename_asset', 'assets/a.png', 'b')).toBeNull()
    expect(refused('aleph:rename_asset', 'a.png', 'b.png')).not.toBeNull()
    expect(refused('aleph:rename_asset', 'assets/a.png', '')).toMatch(/new name/)
    expect(refused('aleph:rename_asset', 'assets/a.png', 'b\0')).toMatch(/new name/)
    expect(refused('aleph:rename_asset', 'assets/a.png')).toMatch(/new name/)
  })

  it('aleph:reveal_assets takes a list of them', () => {
    expect(refused('aleph:reveal_assets', ['assets/a.png', 'assets/b.pdf'])).toBeNull()
    expect(refused('aleph:reveal_assets', [])).toBeNull()
    expect(refused('aleph:reveal_assets', ['assets/a.png', '/etc/passwd'])).not.toBeNull()
    expect(refused('aleph:reveal_assets', 'assets/a.png')).toMatch(/their paths/)
  })
})

describe('the clean-up of unused attachments', () => {
  it('aleph:trash_unused_assets takes a list of plain file names', () => {
    expect(refused('aleph:trash_unused_assets', ['a.png', 'b c.pdf'])).toBeNull()
    expect(refused('aleph:trash_unused_assets', [])).toBeNull()
    expect(refused('aleph:trash_unused_assets', 'a.png')).toMatch(/names of the files/)
    expect(refused('aleph:trash_unused_assets', [''])).toMatch(/needs a name/)
    expect(refused('aleph:trash_unused_assets', [3])).toMatch(/needs a name/)
    for (const name of ['../a.png', 'assets/a.png', 'a\\b.png', '..', 'a\0.png']) {
      expect(refused('aleph:trash_unused_assets', ['ok.png', name])).toMatch(/not a file name/)
    }
  })
})

describe('a web address', () => {
  for (const channel of ['aleph:link_preview', 'aleph:keep_page_estimate', 'aleph:link_picture_wanted']) {
    it(`${channel} takes http and https alone`, () => {
      expect(refused(channel, 'https://example.com/a?b=1#c')).toBeNull()
      expect(refused(channel, 'http://example.com')).toBeNull()
      expect(refused(channel, 'file:///etc/passwd')).toMatch(/http or https/)
      expect(refused(channel, 'javascript:alert(1)')).toMatch(/http or https/)
      expect(refused(channel, 'ftp://example.com')).toMatch(/http or https/)
      expect(refused(channel, 'example.com')).toMatch(/not a web address/)
      expect(refused(channel, 'https://exa\0mple.com')).toMatch(/cannot hold/)
      expect(refused(channel, '')).not.toBeNull()
      expect(refused(channel, 5)).not.toBeNull()
    })
  }

  it('aleph:write_link_picture takes a card’s address and the bytes of its picture', () => {
    const bytes = new Uint8Array([0xff, 0xd8, 0xff])
    expect(refused('aleph:write_link_picture', 'https://example.com/a', bytes.buffer)).toBeNull()
    expect(refused('aleph:write_link_picture', 'https://example.com/a', bytes)).toBeNull()
    expect(refused('aleph:write_link_picture', 'file:///etc/passwd', bytes)).toMatch(/http or https/)
    expect(refused('aleph:write_link_picture', 'https://example.com/a', 'data:image/png;base64,AAEC')).toMatch(/its bytes/)
    expect(refused('aleph:write_link_picture', 'https://example.com/a')).toMatch(/its bytes/)
  })

  it('aleph:keep_page takes its address, title and parts', () => {
    const parts = { article: true, copy: false, picture: true, archive: false }
    expect(refused('aleph:keep_page', { url: 'https://example.com/a', title: 'A page', parts })).toBeNull()
    expect(refused('aleph:keep_page', { url: 'https://example.com/a', title: '', parts })).toBeNull()
    expect(refused('aleph:keep_page', { url: 'file:///etc/passwd', title: 'A page', parts })).toMatch(/http or https/)
    expect(refused('aleph:keep_page', { url: 'https://example.com', title: 3, parts })).toMatch(/title/)
    expect(refused('aleph:keep_page', { url: 'https://example.com', title: 'x', parts: { article: true } })).toMatch(/copy/)
    expect(refused('aleph:keep_page', { url: 'https://example.com', title: 'x' })).toMatch(/parts/)
    expect(refused('aleph:keep_page', null)).not.toBeNull()
    expect(refused('aleph:keep_page', 'https://example.com')).not.toBeNull()
  })
})

describe('a site', () => {
  it('aleph:site_icon takes a host name', () => {
    expect(refused('aleph:site_icon', 'example.com')).toBeNull()
    expect(refused('aleph:site_icon', 'news.example.co.uk')).toBeNull()
    expect(refused('aleph:site_icon', '[::1]')).toBeNull()
    expect(refused('aleph:site_icon', '192.168.0.1')).toBeNull()
    expect(refused('aleph:site_icon', 'https://example.com/')).toMatch(/host name/)
    expect(refused('aleph:site_icon', 'a b')).toMatch(/host name/)
    expect(refused('aleph:site_icon', 'a\0b')).toMatch(/host name/)
    expect(refused('aleph:site_icon', '')).not.toBeNull()
    expect(refused('aleph:site_icon', 'a'.repeat(300))).not.toBeNull()
    expect(refused('aleph:site_icon', undefined)).not.toBeNull()
  })
})

describe('the identity channels', () => {
  const DEVICE = 'ab'.repeat(32)

  it('the calls with no arguments take none', () => {
    for (const channel of [
      'identity:state',
      'identity:sheet',
      'identity:challenge',
      'identity:ask',
      'identity:cancel-ask',
      'identity:rejoin',
      'identity:forget-key',
    ]) {
      expect(refused(channel)).toBeNull()
      expect(refused(channel, 'x')).not.toBeNull()
    }
  })

  it('take a passphrase as text, or null where a store may already be unlocked, and refuse the rest', () => {
    expect(refused('identity:unlock', 'correct horse battery')).toBeNull()
    expect(refused('identity:unlock', null)).not.toBeNull()
    expect(refused('identity:unlock', 7)).not.toBeNull()
    expect(refused('identity:create', null)).toBeNull()
    expect(refused('identity:create', 'a passphrase')).toBeNull()
    expect(refused('identity:create', 5)).not.toBeNull()
    expect(refused('identity:create')).not.toBeNull()
    expect(refused('identity:recover', 'one two three', null, false)).toBeNull()
    expect(refused('identity:recover', 'one two three', 'a passphrase', true)).toBeNull()
    expect(refused('identity:recover', 3, null, false)).not.toBeNull()
    expect(refused('identity:recover', 'one two three', 4, false)).not.toBeNull()
    expect(refused('identity:recover', 'one two three', null)).not.toBeNull()
    expect(refused('identity:recover', 'one two three', null, 'yes')).not.toBeNull()
  })

  it('take lists of words, and a device by its key', () => {
    expect(refused('identity:confirm-sheet', ['abandon', 'ability', 'able'])).toBeNull()
    expect(refused('identity:confirm-sheet', 'abandon')).not.toBeNull()
    expect(refused('identity:confirm-sheet', ['abandon', 3])).not.toBeNull()
    expect(
      refused(
        'identity:confirm-sheet',
        Array.from({ length: 25 }, () => 'a'),
      ),
    ).not.toBeNull()
    // An approval takes the five words alone: the first names the request, so no device is sent.
    expect(refused('identity:approve', ['a', 'b', 'c', 'd', 'e'])).toBeNull()
    expect(refused('identity:approve', 'a b c d e')).not.toBeNull()
    expect(refused('identity:approve', ['a', 3])).not.toBeNull()
    expect(refused('identity:approve', DEVICE)).not.toBeNull()
    expect(refused('identity:remove', DEVICE)).toBeNull()
    expect(refused('identity:remove', 'abc')).not.toBeNull()
  })

  it('a refusal never quotes what was typed', () => {
    const typed = 'my secret passphrase'
    expect(refused('identity:unlock', 7)).not.toContain(typed)
    expect(refused('identity:remove', typed)).not.toContain(typed)
    expect(refused('identity:confirm-sheet', [typed, 3])).not.toContain(typed)
    expect(refused('identity:recover', typed.repeat(2000), null)).not.toContain(typed)
  })
})

describe('a past version', () => {
  it('is named by a full commit id', () => {
    expect(isCommitId(COMMIT)).toBe(true)
    expect(isCommitId('0123456789abcdef0123456789abcdef01234567')).toBe(true)
    for (const bad of ['', 'HEAD', '--output=x', '-' + 'a'.repeat(39), 'A'.repeat(40), 'a'.repeat(39), 'a'.repeat(41), `${COMMIT}\n`, 7, null]) {
      expect(isCommitId(bad)).toBe(false)
    }
  })

  it('history_open takes the id and a block', () => {
    expect(registryChecks('history_open')).toBe(true)
    expect(registryChecks('get_block')).toBe(false)
    expect(checkRegistryArguments('history_open', { commit: COMMIT, blockId: 'v0000000-0000-4000-a000-000000000001' })).toBeNull()
    expect(checkRegistryArguments('history_open', { commit: '--output=/tmp/x', blockId: 'b' })).toMatch(/commit id/)
    expect(checkRegistryArguments('history_open', { commit: COMMIT })).toMatch(/block/)
    expect(checkRegistryArguments('history_open', { blockId: 'b' })).toMatch(/commit id/)
  })

  it('an unchecked channel passes', () => {
    expect(checkRegistryArguments('get_block', {})).toBeNull()
    expect(checkAppChannelArguments('aleph:anything', [])).toBeNull()
  })
})
