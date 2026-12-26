import { describe, expect, it } from 'vitest'
import { placeholderByCode, placeholderOfEntry, SYNC_PLACEHOLDERS } from './sync-placeholders.js'
import { CLOUD_ONLY_CODE, NEXTCLOUD_ONLY_CODE, OWNCLOUD_ONLY_CODE } from './types/workspace.js'

const by = (service: string) => SYNC_PLACEHOLDERS.find((p) => p.service === service)

describe('every sync service’s placeholder, in one table (#1942)', () => {
  it('names each service’s placeholder of a file', () => {
    const forms = (service: string) => ['2026-10.org', 'home.org', '05.loro'].map((name) => by(service)?.nameFor(name))
    expect(forms('iCloud')).toEqual(['.2026-10.org.icloud', '.home.org.icloud', '.05.loro.icloud'])
    expect(forms('Nextcloud')).toEqual(['2026-10.org.nextcloud', 'home.org.nextcloud', '05.loro.nextcloud'])
    expect(forms('ownCloud')).toEqual(['2026-10.org.owncloud', 'home.org.owncloud', '05.loro.owncloud'])
  })

  it('reads the file and the code a placeholder stands for, and nothing from any other entry', () => {
    expect(placeholderOfEntry('.2026-10.org.icloud')).toEqual({ name: '2026-10.org', code: CLOUD_ONLY_CODE })
    expect(placeholderOfEntry('2026-10.org.nextcloud')).toEqual({ name: '2026-10.org', code: NEXTCLOUD_ONLY_CODE })
    expect(placeholderOfEntry('2026-10.org.owncloud')).toEqual({ name: '2026-10.org', code: OWNCLOUD_ONLY_CODE })
    for (const entry of ['2026-10.org', '.2026-10.org', '2026-10.org.icloud', '.2026-10.org.nextcloud.tmp', '2026-10.nextcloud.org']) {
      expect(placeholderOfEntry(entry), entry).toBeNull()
    }
  })

  it('reads a hidden .<name>.icloud as iCloud’s alone', () => {
    expect(by('Nextcloud')?.heldBy('.home.org.icloud')).toBeNull()
    expect(by('ownCloud')?.heldBy('.home.org.icloud')).toBeNull()
    expect(placeholderOfEntry('.home.org.icloud')?.code).toBe(CLOUD_ONLY_CODE)
  })

  it('finds the service a code names, and none for any other code', () => {
    expect(placeholderByCode(CLOUD_ONLY_CODE)?.service).toBe('iCloud')
    expect(placeholderByCode(NEXTCLOUD_ONLY_CODE)?.service).toBe('Nextcloud')
    expect(placeholderByCode(OWNCLOUD_ONLY_CODE)?.service).toBe('ownCloud')
    for (const code of ['ONLINE_ONLY', 'EACCES', undefined]) expect(placeholderByCode(code)).toBeNull()
  })

  it('gives back the file each placeholder name was made for', () => {
    const names = ['home.org', 'trash.org', '2026-10.org', 'a b.org', 'Ação.org', '05.loro', 'groceries.org', 'x.org', '2026-01.org', 'reading-list.org']
    for (const p of SYNC_PLACEHOLDERS) for (const name of names) expect(p.heldBy(p.nameFor(name)), `${p.service} ${name}`).toBe(name)
  })
})
