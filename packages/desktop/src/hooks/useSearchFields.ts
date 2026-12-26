// The fields a search's Property clause offers: every property, then every
// key nodes hold with no definition behind it, marked ad hoc in the list
// (docs/plans/ad-hoc-keys.md, step 3).

import { useEffect, useMemo, useState } from 'react'
import { withBareKeys, type PropertyDefinition } from '@aleph/shared'
import { useDataVersion } from '../contexts/DataVersion.js'
import { localDataService } from '../services/local-data-service.js'

/**
 * `definitions` and the bare keys no definition names, read again as the
 * workspace changes. Until both reads answer (`loaded` is the definitions'),
 * the fields read ahead of the panel, so its first frame names its clauses'
 * properties.
 */
export function useSearchFields(definitions: readonly PropertyDefinition[], loaded: boolean, readAhead?: PropertyDefinition[]): PropertyDefinition[] {
  const { version } = useDataVersion()
  const [keys, setKeys] = useState<readonly string[] | null>(null)
  useEffect(() => {
    let cancelled = false
    void localDataService.getBareKeys().then((next) => {
      if (!cancelled) setKeys(next)
    })
    return () => {
      cancelled = true
    }
  }, [version, definitions])
  const fields = useMemo(() => withBareKeys(definitions, keys ?? []), [definitions, keys])
  return readAhead !== undefined && (!loaded || keys === null) ? readAhead : fields
}
