package infrapersistence

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
)

// RequestHash encodes ordered, normalized fields without ambiguous delimiters.
func RequestHash(fields ...any) (string, error) {
	raw, err := json.Marshal(fields)
	if err != nil {
		return "", err
	}
	sum := sha256.Sum256(raw)
	return hex.EncodeToString(sum[:]), nil
}
