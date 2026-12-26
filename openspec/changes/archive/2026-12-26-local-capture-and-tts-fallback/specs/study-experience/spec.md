## ADDED Requirements

### Requirement: Unified Dutch-only pronunciation fallback chain

Dutch words and examples across Study, Lookup, Corpus, Library, Notes, Sentences, and drills SHALL expose a play control using strict priority: playable audio file (including load/404 failure) -> device `nl-NL` `SpeechSynthesis` -> device `nl-*` `SpeechSynthesis` -> optional server TTS (`GET /api/tts/lookup`, never paid in Demo) -> unavailable notice. Non-Dutch voices MUST never be used, and active speech MUST cancel on stop, switch, or unmount.

#### Scenario: Missing or 404 audio file falls back to device nl-NL voice before server TTS

- **WHEN** a learner plays a word or example with a null URL or a URL that fails to load (non-autoplay error) on a browser offering an `nl-NL` voice
- **THEN** playback uses the device `nl-NL` voice directly without calling `GET /api/tts/lookup`

#### Scenario: Device with only non-Dutch voices skips SpeechSynthesis and uses optional server TTS

- **WHEN** a learner plays a word or example without a playable audio file on a browser exposing only non-Dutch voices (such as `en-US`)
- **THEN** the player skips `SpeechSynthesis`, requests `GET /api/tts/lookup` (when permitted), and shows `Audio unavailable` if no audio can be returned

#### Scenario: Switching words cancels active SpeechSynthesis immediately

- **WHEN** a learner advances to another word, pauses, or unmounts the view while device `SpeechSynthesis` is speaking
- **THEN** the player cancels the active utterance immediately and prevents stale callbacks from updating playback state

#### Scenario: Autoplay block reports blocked status without routing to SpeechSynthesis

- **WHEN** playing an existing audio file fails with `NotAllowedError`
- **THEN** the player reports `blocked` (`Tap to play audio`) instead of falling back to `SpeechSynthesis` or calling `GET /api/tts/lookup`
