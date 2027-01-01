package dlmmpro_test

import (
	"testing"

	"github.com/MeteoraAg/dlmm-pro-sdk/go/dlmmpro"
	"github.com/MeteoraAg/dlmm-pro-sdk/go/dlmmproidl"
)

func TestBaseFeeNumeratorMatchesTypeScript(t *testing.T) {
	vectors := readVectors[struct {
		Numerators []struct {
			Mode       uint8
			Data       string
			Activation uint64
			Initial    string
			Points     []struct {
				Point       uint64
				Price, Want string
			}
		}
	}](t, "helpers.json")

	for i, v := range vectors.Numerators {
		fee, err := dlmmpro.DecodeBaseFee(dlmmproidl.BaseFeeConfig{BaseFeeMode: v.Mode, Data: [31]uint8(parseHex(t, v.Data))})
		if err != nil {
			t.Fatal(err)
		}
		for _, point := range v.Points {
			got, err := fee.Numerator(point.Point, v.Activation, parseBig(t, point.Price), parseBig(t, v.Initial))
			if err != nil || got != parseU64(t, point.Want) {
				t.Errorf("fee %d at %d and price %s: got %d, %v, want %s", i, point.Point, point.Price, got, err, point.Want)
			}
		}
	}
}
