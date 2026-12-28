# Dictionary Specification Delta

## ADDED Requirements

### Requirement: Optional structured Dutch grammar metadata in lookup responses

`GET /api/lookup?word={token}` SHALL remain backward-compatible with existing clients and MAY include optional structured Dutch grammar metadata when available (`auxiliary` in `hebben` | `zijn` | `hebben / zijn`, `separable` in `sep` | `insep`, `conjugation` past/participle forms, `degrees` comparative/superlative forms, `collocations`, and `related_lemmas` for multi-POS or dual separable/inseparable entries). Clients MUST render cleanly when any optional grammar field is omitted.

#### Scenario: Lookup returns available verb grammar metadata

- **WHEN** an authenticated client calls `GET /api/lookup?word=uittrekken` and structured grammar metadata is available for the lemma
- **THEN** the response includes the existing lemma, article, IPA, and senses fields alongside optional `separable`, `auxiliary`, and `conjugation` fields

#### Scenario: Lookup omits unavailable optional grammar fields without error

- **WHEN** an authenticated client calls `GET /api/lookup?word={token}` for a lemma without extended grammar metadata
- **THEN** the system returns HTTP `200 OK` with standard `dict_entries` fields and omits unavailable optional fields so the UI degrades gracefully
