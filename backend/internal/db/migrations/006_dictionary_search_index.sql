CREATE INDEX IF NOT EXISTS idx_words_lemma_lower_prefix ON words (lower(lemma) text_pattern_ops);
CREATE INDEX IF NOT EXISTS idx_dict_entries_lemma_lower_prefix ON dict_entries (lower(lemma) text_pattern_ops);
CREATE INDEX IF NOT EXISTS idx_dict_forms_form_lower ON dict_forms (lower(form));
