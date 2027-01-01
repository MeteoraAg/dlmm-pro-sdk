// Package dlmmpro is a client for the Meteora DLMM Pro program.
//
// A [Client] reads pools, positions, limit orders and configs, and builds the
// instructions that create and trade against them. Builders send nothing: each
// returns the instructions in the order they have to run, token accounts and SOL
// wrapping included, for the caller to sign and send.
//
// Quotes and liquidity shapes are computed offline from accounts that were read
// earlier.
//
// The generated types and single instructions are in package dlmmproidl.
package dlmmpro
