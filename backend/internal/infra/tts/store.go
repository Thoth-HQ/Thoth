package infratts

import (
	"io/fs"
	"net/url"
	"os"
	"path/filepath"
	"strings"
)

type LocalAudioStore struct {
	root, dir string
}

func NewLocalAudioStore(audioDir string) *LocalAudioStore {
	return &LocalAudioStore{root: audioDir, dir: filepath.Join(audioDir, "lookup")}
}

func validFilename(filename string) bool {
	return !strings.ContainsAny(filename, `/\`) && strings.HasSuffix(filename, ".mp3")
}

func (s *LocalAudioStore) Cached(filename string) bool {
	if !validFilename(filename) {
		return false
	}
	info, err := os.Lstat(filepath.Join(s.dir, filename))
	return err == nil && info.Mode().IsRegular() && info.Size() > 0
}

func (s *LocalAudioStore) Write(filename string, data []byte) error {
	if !validFilename(filename) || len(data) == 0 {
		return os.ErrInvalid
	}
	if err := os.MkdirAll(s.dir, 0o750); err != nil {
		return err
	}
	f, err := os.CreateTemp(s.dir, ".lookup-*")
	if err != nil {
		return err
	}
	defer func() { _ = os.Remove(f.Name()) }()
	if _, err = f.Write(data); err == nil {
		err = f.Chmod(0o644)
	}
	closeErr := f.Close()
	if err != nil {
		return err
	}
	if closeErr != nil {
		return closeErr
	}
	return os.Rename(f.Name(), filepath.Join(s.dir, filename))
}

func (s *LocalAudioStore) AudioExists(audioURL string) bool {
	name, ok := strings.CutPrefix(audioURL, "/audio/")
	if !ok {
		return false
	}
	name, err := url.PathUnescape(name)
	if err != nil || !fs.ValidPath(name) || strings.ContainsAny(name, `\?#`) {
		return false
	}
	root, err := os.OpenRoot(s.root)
	if err != nil {
		return false
	}
	defer func() { _ = root.Close() }()
	info, err := root.Stat(name)
	return err == nil && info.Mode().IsRegular() && info.Size() > 0
}
