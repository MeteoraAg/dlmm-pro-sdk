package dlmmpro

import (
	"fmt"
	"math/big"
	"slices"
	"sort"

	"github.com/gagliardetto/solana-go"
)

// innerTickArrays is how many tick arrays on each side of 0 the bitmap in the
// pool covers. The bitmap extension covers the others.
const innerTickArrays = 512

// positiveTickFactors are 1.0001^(2^i / 2) in Q96.
var positiveTickFactors = bigInts(
	"79232123823359799118286999567",
	"79236085330515764027303304731",
	"79244008939048815603706035061",
	"79259858533276714757314932305",
	"79291567232598584799939703904",
	"79355022692464371645785046466",
	"79482085999252804386437311141",
	"79736823300114093921829183326",
	"80248749790819932309965073892",
	"81282483887344747381513967011",
	"83390072131320151908154831281",
	"87770609709833776024991924138",
	"97234110755111693312479820773",
	"119332217159966728226237229890",
	"179736315981702064433883588727",
	"407748233172238350107850275304",
	"2098478828474011932436660412517",
	"55581415166113811149459800483533",
	"38992368544603139932233054999993551",
)

// negativeTickFactors are 1.0001^(-2^i / 2) in Q64.
var negativeTickFactors = bigInts(
	"18445821805675392311",
	"18444899583751176498",
	"18443055278223354162",
	"18439367220385604838",
	"18431993317065449817",
	"18417254355718160513",
	"18387811781193591352",
	"18329067761203520168",
	"18212142134806087854",
	"17980523815641551639",
	"17526086738831147013",
	"16651378430235024244",
	"15030750278693429944",
	"12247334978882834399",
	"8131365268884726200",
	"3584323654723342297",
	"696457651847595233",
	"26294789957452057",
	"37481735321082",
)

// SqrtPriceAtTick returns the sqrt price of a tick, as Q64.64. The price of a
// tick is 1.0001^tickID, in the smallest units of token Y for one of token X.
func SqrtPriceAtTick(tickID int32) (*big.Int, error) {
	if tickID < MinTickID || tickID > MaxTickID {
		return nil, fmt.Errorf("%w: tick %d is outside %d to %d", ErrInvalidParameter, tickID, MinTickID, MaxTickID)
	}
	return sqrtPriceAtTick(tickID), nil
}

func sqrtPriceAtTick(tickID int32) *big.Int {
	if tickID < 0 {
		return tickPower(negativeTickFactors, -tickID, 64)
	}
	sqrtPrice := tickPower(positiveTickFactors, tickID, 96)
	return sqrtPrice.Rsh(sqrtPrice, 96-64)
}

// tickPower multiplies the factors of the bits that are set in exponent.
func tickPower(factors []*big.Int, exponent int32, precision uint) *big.Int {
	power := new(big.Int).Lsh(bigOne, precision)
	for i, factor := range factors {
		if exponent>>i&1 == 1 {
			power.Mul(power, factor).Rsh(power, precision)
		}
	}
	return power
}

// TickAtSqrtPrice returns the tick at or below a Q64.64 sqrt price.
func TickAtSqrtPrice(sqrtPrice *big.Int) (int32, error) {
	if sqrtPrice == nil || sqrtPrice.Cmp(minSqrtPrice) < 0 || sqrtPrice.Cmp(maxSqrtPrice) > 0 {
		return 0, fmt.Errorf("%w: sqrt price %v is outside %s to %s", ErrInvalidParameter, sqrtPrice, minSqrtPrice, maxSqrtPrice)
	}
	above := sort.Search(MaxTickID-MinTickID+1, func(i int) bool {
		return sqrtPriceAtTick(MinTickID+int32(i)).Cmp(sqrtPrice) > 0
	})
	return MinTickID + int32(above) - 1, nil
}

// AlignTick returns the usable tick at or below tickID. Ranges and limit orders
// can only use multiples of the pool's tick spacing. It panics if that is 0.
func AlignTick(tickID int32, tickSpacing uint16) int32 {
	return floorDiv(tickID, int32(tickSpacing)) * int32(tickSpacing)
}

// IsUsableTick tells if a range or a limit order can use a tick.
func IsUsableTick(tickID int32, tickSpacing uint16) bool {
	return tickSpacing != 0 && tickID >= MinTickID && tickID <= MaxTickID && tickID%int32(tickSpacing) == 0
}

// TickArrayIndex returns the index of the tick array that covers a tick. It
// panics if the tick spacing is 0.
func TickArrayIndex(tickID int32, tickSpacing uint16) int32 {
	return floorDiv(tickID, int32(tickSpacing)*TicksPerArray)
}

// tickArrayIndexes returns the indexes of the tick arrays that cover ticks,
// each once and in ascending order.
func tickArrayIndexes(tickSpacing uint16, tickIDs ...int32) []int32 {
	indexes := make([]int32, len(tickIDs))
	for i, tickID := range tickIDs {
		indexes[i] = TickArrayIndex(tickID, tickSpacing)
	}
	slices.Sort(indexes)
	return slices.Compact(indexes)
}

func rangeTickArrayIndexes(tickSpacing uint16, ranges []TickRange) []int32 {
	tickIDs := make([]int32, 0, 2*len(ranges))
	for _, r := range ranges {
		tickIDs = append(tickIDs, r.LowerID, r.UpperID)
	}
	return tickArrayIndexes(tickSpacing, tickIDs...)
}

func isOuterTickArray(index int32) bool {
	return index < -innerTickArrays || index >= innerTickArrays
}

// outerBitmap returns the pool's bitmap extension if one of the tick arrays
// needs it. It is zero for a pool without one, which the program is told by
// leaving the account out.
func outerBitmap(pool Pool, indexes []int32) (solana.PublicKey, error) {
	if pool.Data.IsBitmapExtensionInitialized == 0 || !slices.ContainsFunc(indexes, isOuterTickArray) {
		return solana.PublicKey{}, nil
	}
	return FindBitmapExtensionAddress(pool.Address)
}

func checkTickSpacing(tickSpacing uint16) error {
	if tickSpacing == 0 || tickSpacing > MaxTickSpacing {
		return fmt.Errorf("%w: tick spacing %d", ErrInvalidParameter, tickSpacing)
	}
	return nil
}

func validateRange(r TickRange, tickSpacing uint16) error {
	if r.LowerID >= r.UpperID || !IsUsableTick(r.LowerID, tickSpacing) || !IsUsableTick(r.UpperID, tickSpacing) {
		return fmt.Errorf("%w: range %d to %d with tick spacing %d", ErrInvalidParameter, r.LowerID, r.UpperID, tickSpacing)
	}
	return nil
}

func floorDiv(x, y int32) int32 {
	quotient := x / y
	if x%y < 0 {
		quotient--
	}
	return quotient
}

func bigInts(values ...string) []*big.Int {
	ints := make([]*big.Int, len(values))
	for i, value := range values {
		ints[i] = mustBigInt(value)
	}
	return ints
}
