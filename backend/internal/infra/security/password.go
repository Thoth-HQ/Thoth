package infrasecurity

import "golang.org/x/crypto/bcrypt"

const dummyHash = "$2b$10$012345678901234567890u0MddFRmvv809YSSqlHiS9p1IEXUhP8S"

type BcryptHasher struct{}

func (BcryptHasher) Hash(password string) (string, error) {
	hash, err := bcrypt.GenerateFromPassword([]byte(password), bcrypt.DefaultCost)
	return string(hash), err
}

func (BcryptHasher) Compare(hash, password string) error {
	return bcrypt.CompareHashAndPassword([]byte(hash), []byte(password))
}

func (h BcryptHasher) CompareDummy(password string) {
	_ = h.Compare(dummyHash, password)
}
