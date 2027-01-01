package dlmmpro

import (
	"math/big"

	"github.com/gagliardetto/solana-go"
)

var (
	DecodeActivation   = decodeActivation
	EncodeActivation   = Activation.parameters
	ValidateDynamicFee = validateDynamicFee
)

// ValidateActivation takes what the vectors have, in place of a whole pool.
func ValidateActivation(activations [2]Activation, liquidityWallet solana.PublicKey, currentPoint uint64,
	activationType ActivationType, initSqrtPrice *big.Int, tickSpacing uint16) error {
	activation := PoolActivation{WhitelistedAddLiquidity: liquidityWallet, Activations: activations}
	return activation.validate(activationContext{
		currentPoint:   currentPoint,
		activationType: activationType,
		initSqrtPrice:  initSqrtPrice,
		tickSpacing:    tickSpacing,
	})
}
