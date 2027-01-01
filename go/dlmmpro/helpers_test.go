package dlmmpro_test

import (
	"encoding/hex"
	"errors"
	"math/big"
	"strconv"
	"testing"

	"github.com/MeteoraAg/dlmm-pro-sdk/go/dlmmpro"
)

// checkFailed tells if an error is the one that a vector expects, and reports when
// only one of the two failed.
func checkFailed(t *testing.T, label string, err error, want bool) bool {
	t.Helper()
	if (err != nil) != want {
		t.Errorf("%s: error %v, want error %t", label, err, want)
		return true
	}
	if err != nil && !errors.Is(err, dlmmpro.ErrInvalidParameter) && !errors.Is(err, dlmmpro.ErrMathOverflow) {
		t.Errorf("%s: error %v wraps no sentinel", label, err)
	}
	return err != nil
}

func parseBig(t *testing.T, s string) *big.Int {
	t.Helper()
	x, ok := new(big.Int).SetString(s, 10)
	if !ok {
		t.Fatalf("invalid integer %q", s)
	}
	return x
}

func parseU64(t *testing.T, s string) uint64 {
	t.Helper()
	x, err := strconv.ParseUint(s, 10, 64)
	if err != nil {
		t.Fatal(err)
	}
	return x
}

func parseHex(t *testing.T, s string) []byte {
	t.Helper()
	data, err := hex.DecodeString(s)
	if err != nil {
		t.Fatal(err)
	}
	return data
}

func vectorLabel(name string, i int) string { return name + " " + strconv.Itoa(i) }
