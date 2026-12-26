package applicationdictionary

import "context"

type AudioStore interface {
	AudioExists(audioURL string) bool
	Cached(filename string) bool
	Write(filename string, data []byte) error
}

type TTSProvider interface {
	Synthesize(ctx context.Context, text string) ([]byte, error)
}

type AudioResult struct {
	Lemma     string
	AudioURL  string
	Available bool
	Cached    bool
}
