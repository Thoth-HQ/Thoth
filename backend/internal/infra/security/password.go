package infrasecurity

import (
	"context"

	"golang.org/x/crypto/bcrypt"
	"golang.org/x/sync/semaphore"
)

const dummyHash = "$2b$10$012345678901234567890u0MddFRmvv809YSSqlHiS9p1IEXUhP8S"

var bcryptSlots = semaphore.NewWeighted(4)

type BcryptHasher struct{}

func (BcryptHasher) Hash(ctx context.Context, password string) (string, error) {
	if err := bcryptSlots.Acquire(ctx, 1); err != nil {
		return "", err
	}
	defer bcryptSlots.Release(1)
	hash, err := bcrypt.GenerateFromPassword([]byte(password), bcrypt.DefaultCost)
	return string(hash), err
}

func (BcryptHasher) Compare(ctx context.Context, hash, password string) error {
	if err := bcryptSlots.Acquire(ctx, 1); err != nil {
		return err
	}
	defer bcryptSlots.Release(1)
	return bcrypt.CompareHashAndPassword([]byte(hash), []byte(password))
}

func (h BcryptHasher) CompareDummy(ctx context.Context, password string) {
	_ = h.Compare(ctx, dummyHash, password)
}
