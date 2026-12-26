package infracapture

import (
	"bytes"
	"context"
	"image"
	"image/jpeg"
	_ "image/png"
	"io"

	"golang.org/x/sync/semaphore"

	d "thoth/backend/internal/domain/capture"
)

const MaxUpload = 5 << 20

var imageSlots = semaphore.NewWeighted(2)

func SanitizeImage(ctx context.Context, r io.Reader) ([]byte, error) {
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
