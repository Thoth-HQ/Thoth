import { useT, writeError } from '../i18n/messages'
import { useState } from 'react'
import { createDeck, deleteDeck, getDecks, removeDeckFromShelf, updateDeckSettings } from '../api/client'
import { invalidateStudyCache } from '../session/cache'
import { evictPrivateDeckPack } from '../session/packStore'
import { DeckLibrary } from './DeckLibrary'
import { LoadState, useLoad } from './LoadState'

export function DecksSection({ userId, onActiveDeckChange }: { userId: number; onActiveDeckChange: () => void }) {
  const t = useT()
  const { data, setData, failed, retry } = useLoad(getDecks)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  if (!data) return <LoadState failed={failed} retry={retry} />
  const { decks } = data

  const activeId = decks.find(deck => deck.is_active)?.id

  async function save(change: () => Promise<void>, changesActiveDeck = false) {
    if (saving) return false
    setSaving(true)
    setError('')
    try {
      await change()
      if (changesActiveDeck) onActiveDeckChange()
      else invalidateStudyCache()
      return true
    } catch (reason) {
      setError(writeError(reason, t('Could not update deck. Try again.')))
      return false
    } finally {
      setSaving(false)
    }
  }

  async function addToShelf(id: number, activate: boolean) {
    await save(async () => {
      const updated = await updateDeckSettings(id, { is_active: activate })
      setData({ decks: decks.map(deck => deck.id === id ? updated : activate ? { ...deck, is_active: false } : deck) })
    }, activate && id !== activeId)
  }

  return (
    <>
      {error && <p role="alert" className="text-sm text-[var(--accent-danger)]">{error}</p>}
      <DeckLibrary
        decks={decks}
        saving={saving}
        onSelectDeck={deck => addToShelf(deck.id, true)}
        onAddToShelf={id => addToShelf(id, false)}
        onRemoveFromShelf={async id => {
          await save(async () => {
            await removeDeckFromShelf(id)
            if (id === activeId) retry()
            else setData({ decks: decks.map(deck => deck.id === id ? { ...deck, in_shelf: false } : deck) })
          }, id === activeId)
        }}
        onCreateDeck={input => save(async () => {
          const created = await createDeck(input)
          setData({ decks: [...decks, created] })
        })}
        onDeleteDeck={id => save(async () => {
          await deleteDeck(id)
          void evictPrivateDeckPack(userId, id)
          retry()
        }, id === activeId)}
      />
    </>
  )
}
