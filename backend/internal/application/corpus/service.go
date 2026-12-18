package applicationcorpus

import (
	"context"
	"errors"
	"log/slog"
	"regexp"
	"strings"

	"thoth/backend/internal/domain/corpus"
)

var shortWord = regexp.MustCompile(`^[\pL\pN]{1,2}$`)

type Service struct {
	repo domaincorpus.Repository
}

func New(repo domaincorpus.Repository) *Service {
	return &Service{repo: repo}
}

func pageFilter(register string, limit, offset int) (domaincorpus.Filter, error) {
	if limit == 0 {
		limit = 10
	}
	if limit < 1 || limit > 30 || offset < 0 || offset > 200 {
		return domaincorpus.Filter{}, domaincorpus.ErrInvalidInput
	}
	reg, err := domaincorpus.ParseRegister(register)
	// Fetch a bounded prefix so offsets apply once, after merging both rankings.
	return domaincorpus.Filter{Register: reg, Limit: offset + limit + 1}, err
}

func (s *Service) Search(ctx context.Context, in SearchInput) (SearchResult, error) {
	filter, err := pageFilter(in.Register, in.Limit, in.Offset)
	if err != nil {
		return SearchResult{}, err
	}
	query, err := domaincorpus.NormalizeQuery(in.Query)
	if err != nil {
		return SearchResult{}, err
	}
	forms := domaincorpus.PhraseForms(query)
	if !strings.ContainsAny(query, ` %_\`) && domaincorpus.BuildFTSQuery(forms) != "" {
		word, err := s.repo.FindCorpusLemmaContext(ctx, query)
		if errors.Is(err, domaincorpus.ErrNotFound) {
			word = domaincorpus.WordContext{Lemma: query}
		} else if err != nil {
			return SearchResult{}, err
		}
		forms, err = s.expand(ctx, word)
		if err != nil {
			return SearchResult{}, err
		}
	}
	page, err := s.search(ctx, query, forms, filter, in.Offset)
	return SearchResult{Query: query, Page: page}, err
}

func (s *Service) WordExamples(ctx context.Context, in WordExamplesInput) (WordExamplesResult, error) {
	filter, err := pageFilter(in.Register, in.Limit, in.Offset)
	if err != nil || in.WordID <= 0 {
		return WordExamplesResult{}, domaincorpus.ErrInvalidInput
	}
	word, err := s.repo.FindWordCorpusContext(ctx, in.WordID)
	if err != nil {
		return WordExamplesResult{}, err
	}
	forms, err := s.expand(ctx, word)
	if err != nil {
		return WordExamplesResult{}, err
	}
	filter.ExcludeNL = word.Examples
	page, err := s.search(ctx, word.Lemma, forms, filter, in.Offset)
	return WordExamplesResult{WordID: word.ID, Lemma: word.Lemma, Page: page}, err
}

func (s *Service) expand(ctx context.Context, word domaincorpus.WordContext) ([]string, error) {
	dict, err := s.repo.ListWordFormsForLemma(ctx, word.Lemma)
	if err != nil {
		return nil, err
	}
	return domaincorpus.ExpandWordForms(word, dict), nil
}

func (s *Service) search(ctx context.Context, query string, forms []string, filter domaincorpus.Filter, offset int) (Page, error) {
	filter.BoostPattern = `\m` + regexp.QuoteMeta(query) + `\M`
	literal := strings.ContainsAny(query, `%_\`)
	if literal {
		filter.MustPattern = regexp.QuoteMeta(query)
	} else {
		for _, form := range forms {
			if strings.Contains(form, " ") {
				filter.MustPattern = domaincorpus.WordPattern(forms)
				break
			}
		}
	}

	items := make([]domaincorpus.Sentence, 0, filter.Limit)
	seen := make(map[int64]bool)
	merge := func(rows []domaincorpus.Sentence) {
		for _, row := range rows {
			if !seen[row.ID] {
				seen[row.ID] = true
				items = append(items, row)
			}
		}
	}
	var ftsCount, trigramCount int
	if ts := domaincorpus.BuildFTSQuery(forms); ts != "" {
		rows, err := s.repo.SearchCorpusFTS(ctx, ts, filter)
		if err != nil {
			return Page{}, err
		}
		ftsCount = len(rows)
		merge(rows)
	}

	trigramFallback := len(items) == 0 || (len(items) < filter.Limit && (literal || strings.Contains(query, " ")))
	if trigramFallback {
		// Short stop words such as "er" would also match fragments of "dokter".
		if shortWord.MatchString(query) {
			filter.MustPattern = filter.BoostPattern
		}
		rows, err := s.repo.SearchCorpusTrigram(ctx, "%"+domaincorpus.EscapeLike(query)+"%", filter)
		if err != nil {
			return Page{}, err
		}
		trigramCount = len(rows)
		merge(rows)
	}
	pageLimit := filter.Limit - 1 - offset
	hasMore := len(items) >= filter.Limit && offset+pageLimit <= 200
	items = items[min(offset, len(items)):min(len(items), filter.Limit-1)]
	for i := range items {
		items[i].Highlights = domaincorpus.FindHighlights(items[i].NL, []string{query}, forms)
	}
	slog.DebugContext(ctx, "corpus search executed", "forms_count", len(forms), "fts_count", ftsCount, "trigram_fallback", trigramFallback,
		"trigram_count", trigramCount, "returned_count", len(items), "has_more", hasMore)
	return Page{Items: items, HasMore: hasMore}, nil
}
