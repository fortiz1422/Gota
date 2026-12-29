import { describe, expect, it } from 'vitest'
import { matchProfileName } from './profile-name-match'

const profile = { id: 'p', display_name: 'Viviana Inés Lucchini', default_category: 'Casa/Mantenimiento' }

describe('matchProfileName', () => {
  it('matches the profile name ignoring case and accents', () => {
    expect(matchProfileName('VIVIANA INES LUCCHINI', [profile])).toMatchObject({
      profile_id: 'p',
      match_type: 'exact',
    })
  })

  it('does not guess between two profiles or on a partial name', () => {
    expect(matchProfileName('Viviana Ines Lucchini', [profile, { ...profile, id: 'q' }])).toBeNull()
    expect(matchProfileName('Viviana', [profile])).toBeNull()
  })
})
