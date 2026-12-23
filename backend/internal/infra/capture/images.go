package infracapture

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"image"
	"image/jpeg"
	_ "image/png"
	"io"
	"os"
	"strconv"

	"golang.org/x/sync/semaphore"

	d "thoth/backend/internal/domain/capture"
)

const MaxUpload = 5 << 20

type LocalImageStore struct{ dir string }

func NewLocalImageStore(dir string) *LocalImageStore { return &LocalImageStore{dir} }

var imageSlots = semaphore.NewWeighted(2)

func clean(ctx context.Context, r io.Reader) ([]byte, error) {
	b, err := io.ReadAll(io.LimitReader(r, MaxUpload+1))
	if err != nil {
		return nil, err
	}
	if len(b) > MaxUpload {
		return nil, d.ErrTooLarge
	}
	cfg, format, err := image.DecodeConfig(bytes.NewReader(b))
	if err != nil || format != "jpeg" && format != "png" || cfg.Width > 4096 || cfg.Height > 4096 || cfg.Width*cfg.Height > 16777216 {
		return nil, d.ErrInvalid
	}
	if err := imageSlots.Acquire(ctx, 1); err != nil {
		return nil, err
	}
	defer imageSlots.Release(1)
	img, _, err := image.Decode(bytes.NewReader(b))
	if err != nil {
		return nil, d.ErrInvalid
	}
	var out bytes.Buffer
	if err = jpeg.Encode(&out, img, &jpeg.Options{Quality: 85}); err != nil {
		return nil, err
	}
	if out.Len() > MaxUpload {
		return nil, d.ErrTooLarge
	}
	return out.Bytes(), nil
}

func (s *LocalImageStore) user(u int64, create bool) (*os.Root, error) {
	if u <= 0 {
		return nil, d.ErrInvalid
	}
	if create {
		if err := os.MkdirAll(s.dir, 0700); err != nil {
			return nil, err
		}
	}
	root, err := os.OpenRoot(s.dir)
	if err != nil {
		return nil, err
	}
	defer func() { _ = root.Close() }()
	name := strconv.FormatInt(u, 10)
	if create {
		if err = root.Mkdir(name, 0700); err != nil && !errors.Is(err, os.ErrExist) {
			return nil, err
		}
	}
	info, err := root.Lstat(name)
	if err != nil {
		return nil, err
	}
	if !info.IsDir() {
		return nil, d.ErrInvalid
	}
	return root.OpenRoot(name)
}

func (s *LocalImageStore) Save(ctx context.Context, u int64, r io.Reader) (string, []byte, error) {
	b, err := clean(ctx, r)
	if err != nil {
		return "", nil, err
	}
	root, err := s.user(u, true)
	if err != nil {
		return "", nil, err
	}
	defer func() { _ = root.Close() }()
	var key [16]byte
	rand.Read(key[:])
	name := hex.EncodeToString(key[:]) + ".jpg"
	tmp := name + ".tmp"
	f, err := root.OpenFile(tmp, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if err != nil {
		return "", nil, err
	}
	defer func() { _ = root.Remove(tmp) }()
	_, err = f.Write(b)
	closeErr := f.Close()
	if err != nil {
		return "", nil, err
	}
	if closeErr != nil {
		return "", nil, closeErr
	}
	if err = root.Rename(tmp, name); err != nil {
		return "", nil, err
	}
	return name, b, nil
}

func validName(name string) bool {
	if len(name) != 36 || name[32:] != ".jpg" {
		return false
	}
	_, err := hex.DecodeString(name[:32])
	return err == nil
}

func (s *LocalImageStore) Read(u int64, name string) ([]byte, error) {
	if !validName(name) {
		return nil, d.ErrInvalid
	}
	root, err := s.user(u, false)
	if err != nil {
		return nil, err
	}
	defer func() { _ = root.Close() }()
	return root.ReadFile(name)
}

func (s *LocalImageStore) Delete(u int64, name string) error {
	if !validName(name) {
		return d.ErrInvalid
	}
	root, err := s.user(u, false)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	defer func() { _ = root.Close() }()
	err = root.Remove(name)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	return err
}
