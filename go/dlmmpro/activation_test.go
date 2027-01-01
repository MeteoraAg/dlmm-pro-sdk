package dlmmpro_test

import (
	"bytes"
	"errors"
	"testing"

	"github.com/gagliardetto/solana-go"

	"github.com/MeteoraAg/dlmm-pro-sdk/go/dlmmpro"
	"github.com/MeteoraAg/dlmm-pro-sdk/go/dlmmproidl"
)

func TestActivationsMatchTypeScript(t *testing.T) {
	vectors := readVectors[struct {
		Parameters []struct {
			Mode   dlmmpro.ActivationMode
			Target string
			Points [3]string
			Want   encodedVector
		}
		Decoded []struct {
			Mode  uint8
			Data  string
			Point uint64
			Want  struct {
				Error, Swap, Add, Remove bool
				Target                   string
			}
		}
	}](t, "helpers.json")

	for i, v := range vectors.Parameters {
		name := vectorLabel("parameters", i)
		activation := dlmmpro.Activation{
			Mode:                 v.Mode,
			TargetIncreaseBps:    parseU64(t, v.Target),
			SwapPoint:            parseU64(t, v.Points[0]),
			AddLiquidityPoint:    parseU64(t, v.Points[1]),
			RemoveLiquidityPoint: parseU64(t, v.Points[2]),
		}
		info, err := dlmmpro.EncodeActivation(activation)
		if checkFailed(t, name, err, v.Want.Error) {
			continue
		}
		if info.ActivationMode != uint8(v.Mode) || !bytes.Equal(info.Data[:], parseHex(t, v.Want.Data)) {
			t.Errorf("%s: got %x, want %s", name, info.Data, v.Want.Data)
		}
	}
	for i, v := range vectors.Decoded {
		name := vectorLabel("activation", i)
		info := dlmmproidl.PoolActivationInfoParameters{ActivationMode: v.Mode, Data: [15]uint8(parseHex(t, v.Data))}
		// An unknown mode is an error in TypeScript. Here it allows nothing.
		a := dlmmpro.DecodeActivation(info)
		swap, add, remove := a.CanSwap(v.Point), a.CanAddLiquidity(v.Point), a.CanRemoveLiquidity(v.Point)
		if swap != v.Want.Swap || add != v.Want.Add || remove != v.Want.Remove {
			t.Errorf("%s at %d: got %t %t %t, want %+v", name, v.Point, swap, add, remove, v.Want)
		}
		if !v.Want.Error && a.TargetIncreaseBps != parseU64(t, v.Want.Target) {
			t.Errorf("%s: target %d, want %s", name, a.TargetIncreaseBps, v.Want.Target)
		}
	}
}

func TestActivationValidationMatchesTypeScript(t *testing.T) {
	vectors := readVectors[struct {
		Validation []struct {
			Type          dlmmpro.ActivationType
			Current       uint64
			Initial       string
			Spacing       uint16
			Wallet, Error bool
			Activations   [2][2]any
		}
	}](t, "helpers.json")

	for i, v := range vectors.Validation {
		name := vectorLabel("validation", i)
		var wallet solana.PublicKey
		if v.Wallet {
			wallet = solana.SysVarClockPubkey
		}
		var activations [2]dlmmpro.Activation
		for j, entry := range v.Activations {
			activations[j] = dlmmpro.DecodeActivation(dlmmproidl.PoolActivationInfoParameters{
				ActivationMode: uint8(entry[0].(float64)),
				Data:           [15]uint8(parseHex(t, entry[1].(string))),
			})
		}
		err := dlmmpro.ValidateActivation(activations, wallet, v.Current, v.Type, parseBig(t, v.Initial), v.Spacing)
		if (err != nil) != v.Error {
			t.Errorf("%s: error %v, want error %t", name, err, v.Error)
		}
	}
}

func TestActivationParametersRejectsUnknownMode(t *testing.T) {
	_, err := dlmmpro.EncodeActivation(dlmmpro.Activation{Mode: 3})
	if !errors.Is(err, dlmmpro.ErrInvalidParameter) {
		t.Errorf("got %v", err)
	}
}
