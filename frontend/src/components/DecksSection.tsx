import { useState } from 'react'
import { createDeck, deleteDeck, getDecks, removeDeckFromShelf, updateDeckSettings } from '../api/client'
import { invalidateStudyCache } from '../session/cache'
import { evictPrivateDeckPack } from '../session/packStore'
import { DeckLibrary } from './DeckLibrary'
import { LoadState, useLoad } from './LoadState'

export function DecksSection({ userId }: { userId: number }) {
  const { data, setData, failed, retry } = useLoad(getDecks)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState(false)
  if (!data) return <LoadState failed={failed} retry={retry} />
  const { decks } = data

  async function save(change: () => Promise<void>) {
    if (saving) return false
    setSaving(true)
    setError(false)
    try {
      await change()
      invalidateStudyCache()
      return true
    } catch {
      setError(true)
      return false
    } finally {
      setSaving(false)
    }
  }

  async function addToShelf(id: number, activate: boolean) {
    await save(async () => {
      const updated = await updateDeckSettings(id, { is_active: activate })
      setData({ decks: decks.map(deck => deck.id === id ? updated : activate ? { ...deck, is_active: false } : deck) })
    })
  }

  return (
    <>
      {error && <p role="alert" className="text-sm text-[var(--accent-danger)]">Could not update deck. Try again.</p>}
      <DeckLibrary
        decks={decks}
        saving={saving}
        onSelectDeck={deck => addToShelf(deck.id, true)}
        onAddToShelf={id => addToShelf(id, false)}
        onRemoveFromShelf={async id => {
          await save(async () => {
            await removeDeckFromShelf(id)
            setData({ decks: decks.map(deck => deck.id === id ? { ...deck, in_shelf: false } : deck) })
          })
        }}
        onCreateDeck={input => save(async () => {
          const created = await createDeck(input)
          setData({ decks: [...decks, created] })
        })}
        onDeleteDeck={id => save(async () => {
          await deleteDeck(id)
          await evictPrivateDeckPack(userId, id)
          retry()
        })}
      />
    </>
  )
}
